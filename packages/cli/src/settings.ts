import { mkdir, readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { replaceFile, withLock } from './files.js';

// No secrets in here, only which server and which project.
// Loose, so that an older version keeps what a newer one wrote.
const settingsSchema = z.looseObject({
  server: z.string().optional(),
  /** Only if the user turned it on. */
  autoUpdate: z.boolean().optional(),
  /** Who the token belonged to when this computer was paired. Needed to keep reports without a connection. */
  identity: z.object({ server: z.string(), workspaceId: z.string(), memberId: z.string() }).optional(),
  /** By company, then by repository or folder. */
  projects: z.record(z.string(), z.record(z.string(), z.string())).default({}),
  /** Where agents may report by themselves: by person, then by repository or folder, the project they agreed to. */
  agreed: z.record(z.string(), z.record(z.string(), z.string())).default({}),
  /** The same from before what people work on was shared as well. It does not count any more, and only explains why. */
  reporting: z.record(z.string(), z.record(z.string(), z.string())).default({}),
});
export type Settings = z.infer<typeof settingsSchema>;

export interface SettingsFile {
  read(): Promise<Settings>;
  /** Changes them while no other process can. */
  update(change: (current: Settings) => Settings | Promise<Settings>): Promise<void>;
}

export function settingsFolder(env: NodeJS.ProcessEnv, platform = process.platform): string {
  if (env['TEAMBUS_HOME']) return env['TEAMBUS_HOME'];
  if (platform === 'win32') return join(env['APPDATA'] ?? join(homedir(), 'AppData', 'Roaming'), 'teambus');
  if (platform === 'darwin') return join(homedir(), 'Library', 'Application Support', 'teambus');
  return join(env['XDG_CONFIG_HOME'] ?? join(homedir(), '.config'), 'teambus');
}

export function settingsFile(folder: string): SettingsFile {
  const path = join(folder, 'settings.json');
  const read = async (): Promise<Settings> => {
    let text: string;
    try {
      text = await readFile(path, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { projects: {}, agreed: {}, reporting: {} };
      throw error;
    }
    try {
      return settingsSchema.parse(JSON.parse(text));
    } catch {
      // Starting over silently could send reports to another project than the one that was chosen.
      throw new Error(`The settings in ${path} are damaged. Correct the file, or delete it and run teambus pair again.`);
    }
  };
  return {
    read,
    async update(change) {
      await mkdir(folder, { recursive: true, mode: 0o700 });
      await withLock(`${path}.lock`, async () => {
        const settings = await change(await read());
        await replaceFile(path, `${JSON.stringify(settings, null, 2)}\n`);
      });
    },
  };
}
