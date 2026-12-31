import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { withLock } from '../src/files.js';

test('several take over an abandoned lock one after the other', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'teambus-files-'));
  const path = join(folder, 'x.lock');
  try {
    for (let round = 0; round < 40; round += 1) {
      // No process has this number.
      await writeFile(path, '99999999');
      let inside = 0;
      let most = 0;
      const work = async () => {
        inside += 1;
        most = Math.max(most, inside);
        await new Promise((resolve) => setTimeout(resolve, 2));
        inside -= 1;
      };
      await Promise.all([1, 2, 3].map(() => withLock(path, work)));
      expect(most).toBe(1);
    }
    expect(await readdir(folder)).toEqual([]);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}, 60_000);
