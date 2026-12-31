import { errorCodes, observationSchema } from '@teambus/protocol/agent';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { replaceFile, withLock } from './files.js';
import type { SecretStore } from './secrets.js';

/** Where a session belongs. Fixed when the agent starts, so that a later choice cannot send a report to another project. */
export const originSchema = z.object({
  server: z.string(), workspaceId: z.string(), memberId: z.string(),
  /** Tells apart the sessions of agents, also those that started without a connection. */
  key: z.string(),
  /** Where the settings for it are kept, and where it was written. */
  place: z.string(), folder: z.string(),
  repository: z.string().nullable(), branch: z.string().optional(), client: z.string(), workItem: z.string().optional(),
  projectId: z.string(),
  sessionId: z.string().optional(),
});
export type Origin = z.infer<typeof originSchema>;

const waitingSchema = z.object({
  savedAt: z.number(), origin: originSchema, observation: observationSchema,
  /** Why Team Bus refused it. It is not sent again. */
  problem: z.object({ code: z.enum(errorCodes), message: z.string() }).optional(),
  /** Its time is from the clock of this computer, which was not compared with the server when it was written. */
  uncheckedTime: z.boolean().optional(),
});
export type Waiting = z.infer<typeof waitingSchema>;

export const MAX_WAITING = 200;
export class QueueFull extends Error {
  override name = 'QueueFull';
}

const KEY_ACCOUNT = 'queue-key';
const ALGORITHM = 'aes-256-gcm';
const [IV, TAG] = [12, 16];

/** Reports on their way. One encrypted file each, so a damaged one does not affect the others. The key is in the credential store. */
export function reportQueue(folder: string, store: SecretStore, now: () => number = Date.now) {
  const place = join(folder, 'queue');
  const cleared = join(folder, 'queue-cleared');
  let last = 0;

  async function keyOf(create: boolean): Promise<Buffer | undefined> {
    const stored = await store.get(KEY_ACCOUNT);
    if (stored) return Buffer.from(stored, 'base64');
    if (!create) return undefined;
    // Two processes must not make two keys: the reports under the first one would be lost.
    return withLock(join(folder, 'queue-key.lock'), async () => {
      const existing = await store.get(KEY_ACCOUNT);
      const key = existing ? Buffer.from(existing, 'base64') : randomBytes(32);
      if (!existing) await store.set(KEY_ACCOUNT, key.toString('base64'));
      return key;
    });
  }

  const nameOf = ({ savedAt, observation }: Waiting) => `${String(savedAt).padStart(15, '0')}-${observation.eventId}`;
  const names = async () => {
    try {
      return (await readdir(place)).filter((name) => /^\d{15}-[0-9a-f-]{36}$/.test(name)).sort();
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw error;
    }
  };

  async function write(item: Waiting, key: Buffer): Promise<void> {
    const name = nameOf(item);
    const iv = randomBytes(IV);
    // With the name in it, a file cannot be passed off as another one.
    const cipher = createCipheriv(ALGORITHM, key, iv).setAAD(Buffer.from(name));
    const text = Buffer.concat([cipher.update(JSON.stringify(item), 'utf8'), cipher.final()]);
    await replaceFile(join(place, name), Buffer.concat([iv, cipher.getAuthTag(), text]));
  }

  async function read(name: string, key: Buffer): Promise<Waiting | 'unreadable' | 'gone'> {
    let content: Buffer;
    try {
      content = await readFile(join(place, name));
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'gone' : 'unreadable';
    }
    try {
      const decipher = createDecipheriv(ALGORITHM, key, content.subarray(0, IV), { authTagLength: TAG }).setAAD(Buffer.from(name)).setAuthTag(content.subarray(IV, IV + TAG));
      return waitingSchema.parse(JSON.parse(Buffer.concat([decipher.update(content.subarray(IV + TAG)), decipher.final()]).toString('utf8')));
    } catch {
      return 'unreadable';
    }
  }

  return {
    async add(report: Omit<Waiting, 'savedAt'>): Promise<void> {
      await mkdir(place, { recursive: true, mode: 0o700 });
      if ((await names()).length >= MAX_WAITING) throw new QueueFull('Too many reports are waiting.');
      // Always later than the one before, because they are sent in this order.
      last = Math.max(now(), last + 1);
      await write({ ...report, savedAt: last }, (await keyOf(true))!);
    },
    /** The oldest first. */
    async list(): Promise<{ items: Waiting[]; unreadable: number }> {
      const files = await names();
      const key = files.length ? await keyOf(false) : undefined;
      const items: Waiting[] = [];
      let unreadable = 0;
      for (const name of files) {
        const item = key ? await read(name, key) : 'unreadable';
        if (item === 'unreadable') unreadable += 1;
        else if (item !== 'gone') items.push(item);
      }
      return { items, unreadable };
    },
    update: async (item: Waiting) => write(item, (await keyOf(true))!),
    remove: (item: Waiting) => rm(join(place, nameOf(item)), { force: true }),
    async clear(): Promise<void> {
      await rm(place, { recursive: true, force: true });
      await writeFile(cleared, '');
    },
    /** So that a report which is gone is not taken for one that has arrived. */
    clearedAt: () => stat(cleared).then((found) => found.mtimeMs, () => 0),
    /** Only one process sends at a time. Undefined if another one is doing it. */
    async whileSending<T>(work: () => Promise<T>): Promise<T | undefined> {
      await mkdir(folder, { recursive: true, mode: 0o700 });
      return withLock(join(folder, 'sending.lock'), work, false);
    },
  };
}
export type ReportQueue = ReturnType<typeof reportQueue>;
