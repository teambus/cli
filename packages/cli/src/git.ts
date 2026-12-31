import { isNetworkAddress, repositoryName } from '@teambus/protocol/agent';
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);

/** `none`: no repository, or one without a remote. `unclear`: several remotes, and none is called origin. */
export type Repository = { address: string } | 'none' | 'unclear';

/** Team Bus cannot know such a repository. */
export class NoAddress extends Error {}

function isInsideGitFolder(folder: string): boolean {
  for (let current = resolve(folder); ; current = dirname(current)) {
    if (existsSync(join(current, '.git'))) return true;
    if (current === dirname(current)) return false;
  }
}

function gitIn(folder: string) {
  // Only the folder counts, not what a surrounding git command has set. In English, because a message is compared below.
  const env: NodeJS.ProcessEnv = { ...process.env, LC_ALL: 'C', GIT_DIR: undefined, GIT_WORK_TREE: undefined };
  // Started from the home folder: Windows would run a `git.exe` that lies in the current one.
  const options = { cwd: homedir(), timeout: 10_000, windowsHide: true, env };
  // A cloned repository can contain a folder that looks like another repository. git ignores it with this setting.
  return async (...args: string[]) => (await run('git', ['-C', folder, '-c', 'safe.bareRepository=explicit', ...args], options)).stdout.trim();
}

/** Only a hint for others, so any trouble means that it is not known. */
export const branchOf = (folder: string): Promise<string | undefined> =>
  gitIn(folder)('branch', '--show-current').then((name) => (name && name.length <= 200 ? name : undefined), () => undefined);

/** The address of the repository that a folder belongs to, without any user name or password. */
export async function repositoryOf(folder: string): Promise<Repository> {
  const git = gitIn(folder);
  try {
    await git('rev-parse', '--git-dir');
  } catch (error) {
    const { code, stderr } = error as { code?: unknown; stderr?: string };
    // git says the same about a damaged repository.
    if (code === 128 && stderr?.includes('not a git repository') && !isInsideGitFolder(folder)) return 'none';
    // Going on would open reports about this repository to the whole project.
    throw new Error(code === 'ENOENT' ? 'git was not found on this computer.' : 'git could not read this repository.', { cause: error });
  }
  const remotes = (await git('remote')).split(/\r?\n/).filter(Boolean);
  if (!remotes.length) return 'none';
  const remote = remotes.includes('origin') ? 'origin' : remotes.length === 1 ? remotes[0]! : undefined;
  if (!remote) return 'unclear';
  const full = await git('remote', 'get-url', '--', remote);
  const address = repositoryName(full);
  // A path would tell the server about this computer, and an `@` could be the rest of a password.
  if (!isNetworkAddress(full) || !address || address.includes('@')) {
    throw new NoAddress(`The address of the remote "${remote}" cannot be used. Team Bus needs one like https://git.example.com/team/repository.`);
  }
  return { address };
}
