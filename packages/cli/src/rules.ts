import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import type { Tools } from './commands.js';
import { Problem } from './problem.js';
import type { Origin } from './queue.js';

// What may leave this computer.

type Place = Pick<Origin, 'memberId' | 'place' | 'projectId'>;

/** For whom reports may be sent from here. Another project has other readers, so it needs another answer. */
export async function mayReport({ settings, env }: Tools, { memberId, place, projectId }: Place): Promise<boolean> {
  if (env['TEAMBUS_TOKEN'] && env['TEAMBUS_PROJECT']) return env['TEAMBUS_REPORTING'] === 'on' && env['TEAMBUS_PROJECT'] === projectId;
  return (await settings.read()).agreed[memberId]?.[place] === projectId;
}

/** The person agreed when less was shared, so they have to be asked again. */
export async function mustAgreeAgain(tools: Tools, where: Place): Promise<boolean> {
  return !(await mayReport(tools, where)) && !tools.env['TEAMBUS_PROJECT'] && (await tools.settings.read()).reporting[where.memberId]?.[where.place] === where.projectId;
}

/** Why a waiting report must not be sent any more. The user may have changed their mind since it was written. */
export async function heldBack(tools: Tools, origin: Origin, observation: object): Promise<string | undefined> {
  if (!(await mayReport(tools, origin))) return 'Reporting was turned off, or another project was chosen. It is not sent.';
  try {
    return (await isIgnored(origin.folder, observation)) ? 'It contains something that .teambusignore holds back. It is not sent.' : undefined;
  } catch (error) {
    if (error instanceof Problem) return error.message;
    throw error;
  }
}

/** The entries of a person or company with one place changed, or removed. */
export function withPlace(places: Record<string, string> | undefined, place: string, projectId: string | undefined): Record<string, string> {
  const others = Object.fromEntries(Object.entries(places ?? {}).filter(([key]) => key !== place));
  return projectId ? { ...others, [place]: projectId } : others;
}

/** The file belongs to the repository, wherever in it the agent was started. */
function ignoreFile(folder: string): string {
  for (let current = resolve(folder); ; current = dirname(current)) {
    if (existsSync(join(current, '.git'))) return join(current, '.teambusignore');
    if (current === dirname(current)) return join(resolve(folder), '.teambusignore');
  }
}

/** Windows PowerShell writes UTF-16. Any other encoding would silently hold nothing back, so it is refused. */
function decode(content: Buffer): string {
  const isUtf16 = content[0] === 0xff && content[1] === 0xfe;
  return new TextDecoder(isUtf16 ? 'utf-16le' : 'utf-8', { fatal: true }).decode(content);
}

const comparable = (text: string) => text.normalize('NFKC').replaceAll('\\', '/').replace(/\s+/g, ' ').trim().toLowerCase();
/** Everything else in a report is an ID, a time, or one of a few fixed words. */
const NOT_WRITTEN = ['eventId', 'observedAt', 'validUntil', 'asOf', 'changedAt', 'outcome', 'kind', 'confidence', 'lifecycle', 'type', 'visibility', 'supersedes'];
const textsOf = (value: unknown): string[] =>
  typeof value === 'string' ? [value] : value && typeof value === 'object' ? Object.entries(value).flatMap(([key, item]) => (NOT_WRITTEN.includes(key) ? [] : textsOf(item))) : [];

/** Whether something contains what the team does not want to share. */
export async function isIgnored(folder: string, value: object | string): Promise<boolean> {
  let content: string;
  try {
    content = decode(await readFile(ignoreFile(folder)));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw new Problem('The file .teambusignore cannot be read, so nothing is shared. Tell the user to save it as UTF-8.');
  }
  const lines = content.split(/\r?\n/).map(comparable).filter((line) => line && !line.startsWith('#'));
  // Taken for a pattern, it would hold back nothing.
  if (lines.some((line) => line.includes('*'))) throw new Problem('The file .teambusignore contains a wildcard (*), which does not work there, so nothing is shared. Tell the user to write words or paths.');
  const texts = textsOf(value).map(comparable);
  return lines.map((line) => line.replace(/^\.?\//, '')).some((line) => texts.some((text) => text.includes(line)));
}
