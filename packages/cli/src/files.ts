import { open, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';

const TRIES = 100;
const PAUSE_MS = 50;
/** Longer than any work under a lock takes. */
const STALE_MS = 60_000;

/** Whether the owner of a lock was interrupted, so that it will never be removed. */
async function isAbandoned(path: string): Promise<boolean> {
  try {
    const age = Date.now() - (await stat(path)).mtimeMs;
    // From the future: the clock was changed.
    if (age > STALE_MS || age < -STALE_MS) return true;
    const owner = Number(await readFile(path, 'utf8'));
    if (owner) process.kill(owner, 0);
    return false;
  } catch (error) {
    // No such process. Anything else means that the lock has just been removed, or that its owner is somebody else's process.
    return (error as NodeJS.ErrnoException).code === 'ESRCH';
  }
}

/** Windows refuses while somebody is looking at the file. */
async function removeFile(path: string): Promise<void> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await rm(path, { force: true });
    } catch (error) {
      if (attempt === TRIES) throw error;
      await sleep(PAUSE_MS);
    }
  }
}

/** Several may notice it at once. Without this lock around it, the second would remove the new lock of the first. */
async function removeAbandoned(path: string): Promise<void> {
  const guard = `${path}.removing`;
  try {
    await writeFile(guard, String(process.pid), { flag: 'wx' });
  } catch {
    if (await isAbandoned(guard)) await removeFile(guard);
    return sleep(PAUSE_MS);
  }
  try {
    if (await isAbandoned(path)) await removeFile(path);
  } finally {
    await removeFile(guard);
  }
}

/** Undefined if another process holds the lock and `wait` is false. */
export async function withLock<T>(path: string, work: () => Promise<T>, wait: false): Promise<T | undefined>;
export async function withLock<T>(path: string, work: () => Promise<T>): Promise<T>;
export async function withLock<T>(path: string, work: () => Promise<T>, wait = true): Promise<T | undefined> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      await writeFile(path, String(process.pid), { flag: 'wx' });
      break;
    } catch (error) {
      // Windows answers EPERM while another process is just removing the file.
      if (!['EEXIST', 'EPERM'].includes((error as NodeJS.ErrnoException).code ?? '') || attempt === TRIES) throw error;
      if (await isAbandoned(path)) await removeAbandoned(path);
      else if (!wait) return undefined;
      else await sleep(PAUSE_MS);
    }
  }
  try {
    return await work();
  } finally {
    await removeFile(path);
  }
}

/** Another process may read the file at the same moment, so it is replaced as a whole. Only this user can read it. */
export async function replaceFile(path: string, content: string | Buffer): Promise<void> {
  const draft = `${path}.tmp`;
  const file = await open(draft, 'w', 0o600);
  try {
    await file.writeFile(content);
    // Written to the disk before it gets its name, so that a power cut cannot leave an empty file.
    await file.sync();
  } finally {
    await file.close();
  }
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await rename(draft, path);
    } catch (error) {
      // Windows refuses while somebody is reading it.
      if (attempt === TRIES) throw error;
      await sleep(PAUSE_MS);
    }
  }
}
