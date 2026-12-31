import { isOlder, TOOL_VERSION, toolVersionSchema } from '@teambus/protocol/agent';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Refused } from './client.js';
import { connect, Problem, type Tools } from './commands.js';
import { programOf, type Installer } from './npm.js';
import { changeChoice, readChoice, tidy, versionsFolder } from './versions.js';

/** Longer than npm may take. */
const LOADING_MS = 10 * 60_000;

/** The program that npm installed. Missing in a copy of the repository. */
export interface Base {
  folder: string;
  version: string | undefined;
}

function baseOf({ version }: Base): string {
  if (!version) throw new Problem('This is a copy of the repository. Update it with git, or install the program with: npm install -g @teambus/cli');
  return version;
}

/** The chosen version, if it still works. Otherwise the starter falls back to the one from npm. */
async function usedOf(installer: Installer, { folder }: Base, base: string): Promise<string> {
  const { version } = await readChoice(folder, base);
  return version !== undefined && version !== base && (await installer.works(version)) ? version : base;
}

/** Under the lock, because somebody may have tidied up in between. */
function mustBeHere(folder: string, base: string, version: string): void {
  if (version !== base && !existsSync(programOf(folder, version))) throw new Problem('The new version is gone again. Try once more.');
}

const setAutomatic = ({ settings }: Tools, autoUpdate: boolean) => settings.update((current) => ({ ...current, autoUpdate }));

export async function update(tools: Tools, installer: Installer, place: Base, wanted: string | undefined): Promise<void> {
  const base = baseOf(place);
  if (wanted !== undefined && !toolVersionSchema.safeParse(wanted).success) throw new Problem('A version looks like 0.1.0');
  const used = await usedOf(installer, place, base);
  const version = wanted ?? (await installer.newest());
  if (wanted === undefined && !isOlder(used, version)) tools.print(`${used} is the newest version.`);
  else {
    if (version !== base && !(await installer.works(version)) && !(await installer.load(version))) throw new Problem(`Version ${version} does not start on this computer, so ${used} stays. Is Node.js too old?`);
    await changeChoice(place.folder, base, async () => {
      mustBeHere(place.folder, base, version);
      await tidy(place.folder, [used, version]);
      return { version };
    });
    tools.print(`teambus is now ${version}. Restart agents that are running: until then, a part of them uses the version before.`);
  }
  // Otherwise the next automatic update would undo the choice.
  if (wanted === undefined || !(await tools.settings.read()).autoUpdate) return;
  await setAutomatic(tools, false);
  tools.print('Automatic updates are off now, so that this version stays.');
}

export async function automatic(tools: Tools, place: Base, choice: string): Promise<void> {
  if (choice !== 'on' && choice !== 'off') throw new Problem('Say teambus update --auto on, or teambus update --auto off');
  const base = baseOf(place);
  await setAutomatic(tools, choice === 'on');
  if (choice === 'off') await changeChoice(place.folder, base, (current) => ({ ...current, next: undefined }));
  tools.print(choice === 'on'
    ? 'New versions are loaded by themselves from now on, and used once no agent on this computer runs. To go back to an earlier one: teambus update VERSION'
    : 'New versions are only installed with: teambus update');
}

/** Whether the server knows a newer version, or does not understand this one any more. */
async function isBehind(tools: Tools): Promise<boolean> {
  try {
    const { agent } = await connect(tools);
    return agent.tool !== undefined && isOlder(TOOL_VERSION, agent.tool.newest);
  } catch (error) {
    return error instanceof Refused && error.code === 'tool_outdated';
  }
}

/** When an agent starts. A process of its own, because an agent stops its programs when it ends. */
export async function offerUpdate(tools: Tools, { folder, version }: Base, start: string): Promise<void> {
  if (!version || !(await tools.settings.read()).autoUpdate || (await readChoice(folder, version)).next || !(await isBehind(tools))) return;
  // In our folder: on Windows, nobody can delete the folder that a program runs in.
  const child = spawn(process.execPath, [start, 'update', '--load'], { cwd: folder, detached: true, stdio: 'ignore', windowsHide: true });
  child.once('error', () => undefined);
  child.unref();
}

/** Loads the newest version, which is used from the next start without another agent. */
export async function loadNext({ settings }: Tools, installer: Installer, place: Base): Promise<void> {
  const base = baseOf(place);
  if (!(await settings.read()).autoUpdate) return;
  // Every agent that starts asks for this. One at a time is enough, and one that was killed blocks it only for a while.
  const sign = join(versionsFolder(place.folder), 'loading');
  await mkdir(versionsFolder(place.folder), { recursive: true, mode: 0o700 });
  if (await stat(sign).then(({ mtimeMs }) => Date.now() - mtimeMs > LOADING_MS, () => false)) await rm(sign, { force: true });
  try {
    await writeFile(sign, '', { flag: 'wx' });
  } catch {
    return;
  }
  try {
    const newest = await installer.newest();
    const used = await usedOf(installer, place, base);
    if (!isOlder(used, newest) || newest === (await readChoice(place.folder, base)).failed) return;
    const works = (await installer.works(newest)) || (await installer.load(newest));
    const isStillOn = (await settings.read()).autoUpdate;
    await changeChoice(place.folder, base, async (current) => {
      if (!works) return { ...current, failed: newest };
      mustBeHere(place.folder, base, newest);
      await tidy(place.folder, [used, newest]);
      return { ...current, ...(isStillOn && { next: newest }) };
    });
  } finally {
    await rm(sign, { force: true });
  }
}
