import { exec, execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { TOOL_VERSION } from '@teambus/protocol/agent';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { npmInstaller, PACKAGE, programOf } from '../src/npm.js';
import { registry } from './registry.js';

let folder: string;
let source: Awaited<ReturnType<typeof registry>>;
const before = { ...process.env };
beforeAll(async () => {
  folder = await mkdtemp(join(tmpdir(), 'teambus-npm-'));
  source = await registry(folder, PACKAGE);
  Object.assign(process.env, { npm_config_prefix: folder, npm_config_registry: source.address, npm_config_cache: join(folder, 'cache'), npm_config_userconfig: join(folder, 'none') });
}, 60_000);
afterAll(async () => {
  process.env = before;
  await source.close();
  await rm(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

const program = (version: string) => ({ 'dist/main.js': `
  if (process.argv[2] === 'self-test') console.log('${version} true');
  else { console.log('runs ${version}'); process.stdin.on('data', () => { console.log('still ${version}'); process.exit(); }); }` });
const publish = (version: string, files: Record<string, string> = program(version)) => source.publish({ version, scripts: { postinstall: 'node -e "process.exit(1)"' } }, files);

test('real npm puts versions side by side, never touches one that runs, and never runs install scripts', { timeout: 90_000 }, async () => {
  const installer = npmInstaller(folder);
  await publish('1.0.0');
  expect(await installer.load('1.0.0')).toBe(true);
  const running = spawn(process.execPath, [programOf(folder, '1.0.0')]);
  await once(running.stdout, 'data');

  await publish('1.1.0');
  expect(await installer.newest()).toBe('1.1.0');
  expect(await Promise.all([installer.load('1.1.0'), installer.load('1.1.0')])).toEqual([true, true]);
  await publish('1.2.0', { 'dist/main.js': 'throw new Error("broken")' });
  expect(await installer.load('1.2.0')).toBe(false);
  await expect(installer.load('9.9.9')).rejects.toThrow('npm could not do it');
  expect((await readdir(join(folder, 'versions'))).sort()).toEqual(['1.0.0', '1.1.0']);

  // Only half of it is left.
  await rm(programOf(folder, '1.1.0'));
  expect(await installer.works('1.1.0')).toBe(false);
  expect(await installer.load('1.1.0')).toBe(true);
  expect(await installer.works('1.1.0')).toBe(true);

  const answer = once(running.stdout, 'data');
  running.stdin.write('x');
  expect(String(await answer)).toContain('still 1.0.0');
});

test('the package has only what the program needs, and starts without the repository', { timeout: 60_000 }, async () => {
  const target = join(folder, 'packed');
  const script = join(import.meta.dirname, '..', 'pack.ts');
  await promisify(execFile)(process.execPath, ['--conditions=teambus-source', '--import', 'tsx', script, target], { cwd: join(import.meta.dirname, '../../..') });
  const files = (await readdir(target, { recursive: true, withFileTypes: true })).filter((entry) => entry.isFile()).map(({ name }) => name);
  expect(files.sort()).toEqual(['LICENSE', 'README.md', 'THIRD-PARTY.txt', 'main.js', 'package.json', 'start.js']);
  const manifest = JSON.parse(await readFile(join(target, 'package.json'), 'utf8')) as { version: string; dependencies: object };
  expect(manifest).toMatchObject({ version: TOOL_VERSION, license: 'MIT', dependencies: { '@napi-rs/keyring': expect.any(String) as string } });
  expect(Object.keys(manifest.dependencies)).toHaveLength(1);
  const [start, main] = await Promise.all(['start', 'main'].map((name) => readFile(join(target, `dist/${name}.js`), 'utf8')));
  const code = `${start}${main}`;
  // Every part names the file that it comes from.
  const own = [...code.matchAll(/^\s*\/\/ (?!.*node_modules)((?:\.\.\/)*\w+\/\S+\.ts)$/gm)].map(([, path]) => path!);
  expect(own.length).toBeGreaterThan(20);
  expect(own.filter((path) => !/^packages\/(cli|protocol)\/src\/\w+\.ts$/.test(path))).toEqual([]);
  // The last six are inside the MCP package, not in node_modules.
  const notices = await readFile(join(target, 'THIRD-PARTY.txt'), 'utf8');
  for (const name of ['@modelcontextprotocol/server', 'zod', 'ajv', 'ajv-formats', 'content-type', 'fast-deep-equal', 'fast-uri', 'json-schema-traverse']) expect(notices).toMatch(new RegExp(`^${name} \\d`, 'm'));
  // Instead of the compiled part, which npm would bring along.
  const keyring = join(target, 'node_modules/@napi-rs/keyring');
  await promisify(execFile)(process.execPath, ['-e', `require('fs').mkdirSync(${JSON.stringify(keyring)}, { recursive: true })`]);
  await writeFile(join(keyring, 'index.js'), 'exports.Entry = class {}; exports.AsyncEntry = class {};');
  const home = join(folder, 'home');
  const starts = async (...args: string[]) => (await promisify(execFile)(process.execPath, [join(target, 'dist/start.js'), ...args], { cwd: folder, env: { ...process.env, TEAMBUS_HOME: home } })).stdout.trim();
  expect(await starts('--version')).toBe(TOOL_VERSION);

  // The chosen version starts instead, except for `update`. If it is gone, npm's version works.
  const other = programOf(home, '9.0.0');
  await mkdir(dirname(other), { recursive: true });
  await writeFile(other, "console.log('nine')");
  await writeFile(join(home, `versions/choice-${TOOL_VERSION}.json`), JSON.stringify({ version: '9.0.0' }));
  expect(await starts('--version')).toBe('nine');
  expect(await starts('update', '--auto', 'off')).toContain('teambus update');
  await rm(other);
  expect(await starts('--version')).toBe(TOOL_VERSION);

  // A copy of the repository runs its own code, whatever was chosen for the installed program.
  await writeFile(join(target, 'package.json'), JSON.stringify({ ...manifest, version: '0.0.0' }));
  await writeFile(other, "console.log('nine')");
  await writeFile(join(home, 'versions/choice-0.0.0.json'), JSON.stringify({ version: '9.0.0' }));
  expect(await starts('--version')).toBe(TOOL_VERSION);
  await expect(starts('update')).rejects.toThrow('copy of the repository');
});

test('the plugin has the same version in both of its files, and only the expected ones go to npm', async () => {
  const at = join(import.meta.dirname, '../../adapters/claude-code');
  const [one, other] = await Promise.all(['package.json', '.claude-plugin/plugin.json'].map(async (name) => (JSON.parse(await readFile(join(at, name), 'utf8')) as { version: string }).version));
  expect(one).toBe(other);
  const { stdout } = await promisify(exec)('npm pack --dry-run --json', { cwd: at });
  const [{ files }] = JSON.parse(stdout) as [{ files: { path: string }[] }];
  expect(files.map(({ path }) => path).sort()).toEqual(['.claude-plugin/plugin.json', '.mcp.json', 'LICENSE', 'README.md', 'hooks/hooks.json', 'package.json', 'skills/team-awareness/SKILL.md']);
});
