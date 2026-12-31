import { toolVersionSchema } from '@teambus/protocol/agent';
import { rmSync } from 'node:fs';
import { mkdir, readdir, readFile, rename, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { replaceFile, withLock } from './files.js';

/** Which of the versions side by side is used. Nothing that runs is ever replaced. */
const choiceSchema = z.looseObject({
  version: toolVersionSchema.optional(),
  /** Loaded, and used as soon as no agent runs. */
  next: toolVersionSchema.optional(),
  /** Does not start on this computer, so it is not tried again by itself. */
  failed: toolVersionSchema.optional(),
});
export type Choice = z.infer<typeof choiceSchema>;

/** An agent that runs says so every minute. */
const SIGN_MS = 60_000;
/** Longer than a missed sign or two. The number of a program that was killed can later belong to another one. */
const SILENT_MS = 5 * SIGN_MS;
/** Younger folders may belong to a process that has not finished with them. */
const FRESH_MS = 60 * 60_000;

export const versionsFolder = (folder: string) => join(folder, 'versions');
/** One for each version that npm installed: there can be several with nvm, and what somebody installs later counts again. */
const choicePath = (folder: string, base: string) => join(versionsFolder(folder), `choice-${base}.json`);
const runningFolder = (folder: string) => join(folder, 'running');

export async function readChoice(folder: string, base: string): Promise<Choice> {
  try {
    return choiceSchema.parse(JSON.parse(await readFile(choicePath(folder, base), 'utf8')));
  } catch {
    return {};
  }
}

export async function changeChoice(folder: string, base: string, change: (current: Choice) => Choice | Promise<Choice>): Promise<Choice> {
  await mkdir(versionsFolder(folder), { recursive: true, mode: 0o700 });
  return withLock(join(versionsFolder(folder), 'choice.lock'), async () => {
    const choice = await change(await readChoice(folder, base));
    await replaceFile(choicePath(folder, base), JSON.stringify(choice));
    return choice;
  });
}

async function enter(folder: string): Promise<void> {
  const path = join(runningFolder(folder), String(process.pid));
  await mkdir(runningFolder(folder), { recursive: true, mode: 0o700 });
  await writeFile(path, '');
  setInterval(() => void utimes(path, new Date(), new Date()).catch(() => undefined), SIGN_MS).unref();
  process.once('exit', () => rmSync(path, { force: true }));
}

/** Whether another agent on this computer uses the program. */
export async function isInUse(folder: string): Promise<boolean> {
  for (const name of await readdir(runningFolder(folder)).catch(() => [])) {
    if (!/^\d+$/.test(name) || Number(name) === process.pid) continue;
    const path = join(runningFolder(folder), name);
    const doubt = `${path}.doubt`;
    try {
      const silent = Date.now() - (await stat(path)).mtimeMs;
      process.kill(Number(name), 0);
      if (silent < SILENT_MS) {
        await rm(doubt, { force: true });
        return true;
      }
      // The computer may have slept. Then the next sign comes soon.
      const since = await stat(doubt).then(({ mtimeMs }) => mtimeMs, () => undefined);
      if (since === undefined) await writeFile(doubt, '');
      if (since === undefined || Date.now() - since < 2 * SIGN_MS) return true;
    } catch {
      // It was killed, and left its file behind.
      await Promise.all([path, doubt].map((file) => rm(file, { force: true })));
    }
  }
  return false;
}

/** Removes what nobody can need any more. A version goes only while no agent runs, because it may still load parts of its own. */
export async function tidy(folder: string, more: (string | undefined)[]): Promise<void> {
  const versions = versionsFolder(folder);
  const names = await readdir(versions);
  const bases = names.flatMap((name) => /^choice-(.+)\.json$/.exec(name)?.[1] ?? []);
  const choices = await Promise.all(bases.map((base) => readChoice(folder, base)));
  const keep = new Set([...more, ...choices.flatMap(({ version, next }) => [version, next])]);
  const inUse = await isInUse(folder);
  for (const name of names) {
    const isVersion = toolVersionSchema.safeParse(name).success;
    if (isVersion ? inUse || keep.has(name) : !/^(new|old)-/.test(name)) continue;
    const path = join(versions, name);
    try {
      if (Date.now() - (await stat(path)).mtimeMs < FRESH_MS) continue;
      // First out of the way, so that no half of a version is left if a file cannot be deleted.
      const away = isVersion ? join(versions, `old-${name}-${process.pid}`) : path;
      if (isVersion) await rename(path, away);
      await rm(away, { recursive: true, force: true });
    } catch {
      // The next time.
    }
  }
}

/** The version to start with. A new one that waits is taken over only if no agent runs: hooks start the program with every prompt, and the versions would mix. */
export async function choose(folder: string, base: string, isAgent: boolean): Promise<string> {
  let choice = await readChoice(folder, base);
  if (isAgent || choice.next) {
    // Under the lock, so that agents and hooks that start at the same time decide one after the other.
    choice = await changeChoice(folder, base, async (current) => {
      if (isAgent) await enter(folder);
      const { next, ...rest } = current;
      if (!next || (await isInUse(folder))) return current;
      await tidy(folder, [next, current.version]);
      return { ...rest, version: next };
      // Without the lock everybody stays with the version that was chosen before.
    }).catch(() => choice);
  }
  return choice.version ?? base;
}
