import { execFileSync } from 'node:child_process';
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { repositoryOf } from '../src/git.js';

// Starting git takes long on a busy Windows computer, and some tests do it twenty times.
vi.setConfig({ testTimeout: 30_000 });

let folder: string;
beforeEach(() => void (folder = mkdtempSync(join(tmpdir(), 'teambus-git-'))));
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(folder, { recursive: true, force: true });
});
const git = (...args: string[]) => execFileSync('git', ['-C', folder, ...args], { stdio: 'ignore' });

test('no repository, no remote, one remote, several', async () => {
  expect(await repositoryOf(folder)).toBe('none');
  git('init');
  expect(await repositoryOf(folder)).toBe('none');
  git('remote', 'add', 'company', 'git@git.example.test:Acme/Web.git');
  expect(await repositoryOf(folder)).toEqual({ address: 'git.example.test/acme/web' });
  git('remote', 'add', 'fork', 'https://git.example.test/someone/web');
  expect(await repositoryOf(folder)).toBe('unclear');
  git('remote', 'add', 'origin', 'https://git.example.test/acme/api');
  mkdirSync(join(folder, 'deep', 'inside'), { recursive: true });
  expect(await repositoryOf(join(folder, 'deep', 'inside'))).toEqual({ address: 'git.example.test/acme/api' });
});

test('a user name and password in the address stay on the computer', async () => {
  git('init');
  git('remote', 'add', 'origin', 'https://someone:synthetic-password@git.example.test/acme/web.git');
  expect(await repositoryOf(folder)).toEqual({ address: 'git.example.test/acme/web' });
});

test('a folder that git cannot read is an error, not a folder without a repository', async () => {
  await expect(repositoryOf(join(folder, 'missing'))).rejects.toThrow('could not read');
});

test('a damaged repository is an error, not a folder without a repository', async () => {
  // A worktree whose main repository is somewhere else now.
  writeFileSync(join(folder, '.git'), 'gitdir: /nowhere/at/all');
  await expect(repositoryOf(folder)).rejects.toThrow('could not read');
  rmSync(join(folder, '.git'));
  mkdirSync(join(folder, '.git', 'objects'), { recursive: true });
  mkdirSync(join(folder, 'inside'));
  await expect(repositoryOf(join(folder, 'inside'))).rejects.toThrow('could not read');
});

test('a remote that is no network address, or may contain a password, is not sent', async () => {
  git('init');
  git('remote', 'add', 'origin', 'https://git.example.test/a/b');
  for (const address of ['https://u:p@/', '/home/someone/private/web', 'C:\\Users\\someone\\web', '../web', 'file:///srv/web', 'https://u:pa/ss@git.example.test/a/b']) {
    git('remote', 'set-url', 'origin', address);
    await expect(repositoryOf(folder), address).rejects.toThrow('cannot be used');
  }
  git('remote', 'set-url', 'origin', 'work:team/web.git');
  expect(await repositoryOf(folder)).toEqual({ address: 'work/team/web' });
});

test('a folder that only looks like a repository, and settings of another git command, do not count', async () => {
  git('init');
  git('remote', 'add', 'origin', 'https://git.example.test/acme/real');
  const fake = join(folder, 'fake');
  execFileSync('git', ['init', '--bare', fake], { stdio: 'ignore' });
  execFileSync('git', ['--git-dir', fake, 'remote', 'add', 'origin', 'https://git.example.test/acme/fake'], { stdio: 'ignore' });
  await expect(repositoryOf(fake)).rejects.toThrow('could not read');
  vi.stubEnv('GIT_DIR', fake);
  expect(await repositoryOf(folder)).toEqual({ address: 'git.example.test/acme/real' });
});

test('a program called git in the current folder is not run', () => {
  // Any other program will do: it cannot answer like git. Some shells already set this variable, which would hide the fault.
  vi.stubEnv('NoDefaultCurrentDirectoryInExePath', undefined);
  const fake = join(folder, process.platform === 'win32' ? 'git.exe' : 'git');
  copyFileSync(process.execPath, fake);
  chmodSync(fake, 0o755);
  const script = `import { repositoryOf } from ${JSON.stringify(new URL('../src/git.ts', import.meta.url).href)}; console.log(await repositoryOf(${JSON.stringify(tmpdir())}));`;
  const args = ['--import', import.meta.resolve('tsx'), '--conditions=teambus-source', '--input-type=module', '-e', script];
  expect(execFileSync(process.execPath, args, { cwd: folder, encoding: 'utf8' }).trim()).toBe('none');
});
