import { toolVersionSchema } from '@teambus/protocol/agent';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rename, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { Problem } from './problem.js';
import { versionsFolder } from './versions.js';

export const PACKAGE = '@teambus/cli';
const NPM_MS = 5 * 60_000;
const TRIAL_MS = 30_000;

/** What the tool needs from npm. */
export interface Installer {
  newest(): Promise<string>;
  /** Whether this version is here, complete, and starts. */
  works(version: string): Promise<boolean>;
  /** Puts a version next to the others, or repairs it. False if it does not start here. */
  load(version: string): Promise<boolean>;
}

const inside = (prefix: string) => join(prefix, ...(process.platform === 'win32' ? [] : ['lib']), 'node_modules', PACKAGE, 'dist', 'main.js');
export const programOf = (folder: string, version: string) => inside(join(versionsFolder(folder), version));

class TooSlow extends Problem {}

function run(command: string, args: string[], cwd: string, limit: number, shell = false): Promise<string> {
  // Options for Node.js that belong to the project of the agent.
  const env = { ...process.env, NODE_OPTIONS: '' };
  return new Promise((resolve, reject) => {
    // On Windows npm is a script, which only a shell can start. All arguments are ours or checked versions. Folders go through `cwd`.
    const options = { cwd, env, shell, windowsHide: true };
    const child = shell ? spawn([command, ...args].join(' '), options) : spawn(command, args, options);
    const timer = setTimeout(() => {
      // Ending the shell alone would leave npm running.
      if (shell) spawn('taskkill', ['/T', '/F', '/PID', String(child.pid)], { stdio: 'ignore', windowsHide: true }).once('error', () => child.kill());
      else child.kill();
      reject(new TooSlow(`This took longer than ${limit / 1_000} seconds, and was stopped. Try again later.`));
    }, limit);
    let [output, errors] = ['', ''];
    child.stdout.on('data', (part) => (output += String(part)));
    child.stderr.on('data', (part) => (errors += String(part)));
    child.once('error', reject);
    child.once('close', (code) => (code === 0 ? resolve(output.trim()) : reject(new Error(errors.trim() || `${command} stopped with ${code}`))));
    child.once('close', () => clearTimeout(timer));
  });
}

/** Slowness is not an answer: a virus scanner may look at new files first. */
async function starts(program: string, version: string): Promise<boolean> {
  if (!existsSync(program)) return false;
  const answer = await run(process.execPath, [program, 'self-test'], dirname(program), TRIAL_MS).catch((error: unknown) => {
    if (error instanceof TooSlow) throw error;
    return undefined;
  });
  return answer === `${version} ${await hasStore()}`;
}

async function npm(args: string[], cwd: string): Promise<string> {
  try {
    // With --global, npm does not read the settings of a repository, which could name another registry.
    return await run('npm', [...args, '--global', '--loglevel=error'], cwd, NPM_MS, process.platform === 'win32');
  } catch (error) {
    if (error instanceof TooSlow) throw error;
    const { message, code } = error as NodeJS.ErrnoException;
    throw new Problem(code === 'ENOENT' ? 'npm was not found. It comes with Node.js.' : `npm could not do it:\n${message}`);
  }
}

/** Whether this computer can load the compiled part, which not every system has. */
export const hasStore = () => import('@napi-rs/keyring').then(() => true, () => false);

export function npmInstaller(folder: string): Installer {
  const versions = versionsFolder(folder);
  const place = async () => {
    await mkdir(versions, { recursive: true, mode: 0o700 });
    return versions;
  };
  return {
    newest: async () => toolVersionSchema.parse(await npm(['view', PACKAGE, 'version'], await place())),
    works: (version) => starts(programOf(folder, version), version),
    async load(version) {
      const target = join(versions, version);
      const draft = await mkdtemp(join(await place(), 'new-'));
      try {
        // The folder it runs in, so that no path has to go through a shell.
        await npm(['install', '--prefix=.', '--ignore-scripts', '--no-audit', '--no-fund', `${PACKAGE}@${version}`], draft);
        if (!(await starts(inside(draft), version))) return false;
        for (let attempt = 1; ; attempt += 1) {
          try {
            await rename(draft, target);
            return true;
          } catch (error) {
            // Another process was faster, or an incomplete one is in the way, or a virus scanner still reads the new one.
            if (await starts(programOf(folder, version), version)) return true;
            if (attempt === 5) throw new Problem('The new version could not be put in its place. End all agents, and try again.', { cause: error });
            await rename(target, join(versions, `old-${version}-${randomUUID()}`)).catch(() => undefined);
            await sleep(200 * attempt);
          }
        }
      } finally {
        await rm(draft, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => undefined);
      }
    },
  };
}
