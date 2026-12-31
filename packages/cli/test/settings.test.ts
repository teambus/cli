import { spawnSync } from 'node:child_process';
import { mkdtemp, readdir, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { settingsFile } from '../src/settings.js';

let folder: string;
beforeEach(async () => void (folder = await mkdtemp(join(tmpdir(), 'teambus-settings-'))));
afterEach(() => rm(folder, { recursive: true, force: true }));

test('changes at the same time all count, and readers never see half a file', async () => {
  const change = (name: string) => settingsFile(folder).update((current) => ({ ...current, projects: { ...current.projects, [name]: { place: 'project' } } }));
  const names = Array.from({ length: 20 }, (_, index) => `company-${index}`);
  await Promise.all([...names.map(change), ...names.map(() => settingsFile(folder).read())]);
  expect(Object.keys((await settingsFile(folder).read()).projects).sort()).toEqual(names.sort());
  expect(await readdir(folder)).toEqual(['settings.json']);
});

test('a failed change alters nothing and does not block the next one', async () => {
  const file = settingsFile(folder);
  await file.update((current) => ({ ...current, server: 'https://one.example.test' }));
  await expect(file.update(() => Promise.reject(new Error('no')))).rejects.toThrow('no');
  expect(await file.read()).toEqual({ server: 'https://one.example.test', projects: {}, agreed: {}, reporting: {} });
  await file.update((current) => ({ ...current, server: 'https://two.example.test' }));
  expect((await file.read()).server).toBe('https://two.example.test');
});

test('what an interrupted process left behind does not block for ever', async () => {
  const lock = join(folder, 'settings.json.lock');
  const change = () => settingsFile(folder).update((current) => ({ ...current, server: 'https://one.example.test' }));
  // Long ago, or from a time when the clock was wrong.
  for (const minutes of [-2, 60 * 24 * 30]) {
    await writeFile(lock, '');
    const time = new Date(Date.now() + minutes * 60_000);
    await utimes(lock, time, time);
    await change();
    expect(await readdir(folder)).toEqual(['settings.json']);
  }
  // Just now, but by a process that has ended.
  await writeFile(lock, String(spawnSync(process.execPath, ['-e', '']).pid));
  const started = performance.now();
  await change();
  expect(performance.now() - started).toBeLessThan(1_000);
});
