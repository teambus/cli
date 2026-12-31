import { build } from 'esbuild';
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { TOOL_VERSION } from '../protocol/src/versions.js';

/**
 * Puts together what npm gets: `pnpm pack:cli FOLDER`. One file with everything in it, and a small one that starts the chosen version, so that nothing else of this repository can slip in.
 * Only the credential store stays a package of its own, because it is a compiled program for each system.
 */
const here = import.meta.dirname;
const root = join(here, '../..');
const usual = join(here, 'dist/npm');
const target = resolve(process.argv[2] ?? usual);
if (target !== usual && existsSync(target) && readdirSync(target).length) throw new Error(`${target} is not empty`);
const { dependencies } = JSON.parse(readFileSync(join(here, 'package.json'), 'utf8')) as { dependencies: Record<string, string> };
const KEYRING = '@napi-rs/keyring';

rmSync(usual, { recursive: true, force: true });
mkdirSync(join(target, 'dist'), { recursive: true });
const { metafile } = await build({
  entryPoints: [join(here, 'src/start.ts'), join(here, 'src/main.ts')], outdir: join(target, 'dist'), absWorkingDir: root,
  bundle: true, platform: 'node', format: 'esm', target: 'node22', conditions: ['teambus-source'], external: [KEYRING], metafile: true, legalComments: 'none', logLevel: 'warning',
});

/** Their licenses ask for this: the text goes along with the code. */
const used = Object.values(metafile.outputs).flatMap(({ inputs }) => Object.keys(inputs).filter((path) => inputs[path]!.bytesInOutput > 0));
const folders = new Set(used.flatMap((path) => /^.*node_modules\/(?:@[^/]+\/)?[^/]+/.exec(path)?.[0] ?? []));
const notices = [...folders].sort().map((folder) => {
  const { name, version, license } = JSON.parse(readFileSync(join(root, folder, 'package.json'), 'utf8')) as Record<string, string>;
  const file = readdirSync(join(root, folder)).find((entry) => /^licen[cs]e/i.test(entry));
  if (!file) throw new Error(`${name} has no license text`);
  return `${name} ${version} (${license})\n\n${readFileSync(join(root, folder, file), 'utf8').trim()}\n`;
});
/** Some packages contain others, which are not in node_modules. Their texts are in `licenses`, taken from npm by hand. */
const embedded = new Set(used.filter((path) => path.includes('node_modules/')).flatMap((path) =>
  [...readFileSync(join(root, path), 'utf8').matchAll(/^\/\/#region .*node_modules\/\.pnpm\/(@?[^@/]+@[^_/\s]+)/gm)].map(([, name]) => name!)));
for (const name of [...embedded].sort()) {
  const file = join(here, 'licenses', `${name}.txt`);
  if (!existsSync(file)) throw new Error(`${name} is part of another package. Put its license text into ${file}`);
  notices.push(`${readFileSync(file, 'utf8').trim()}\n`);
}
writeFileSync(join(target, 'THIRD-PARTY.txt'), `This program contains:\n\n${notices.join(`\n${'-'.repeat(80)}\n\n`)}`);

for (const file of ['README.md', 'LICENSE']) copyFileSync(join(here, file), join(target, file));
writeFileSync(join(target, 'package.json'), `${JSON.stringify({
  name: '@teambus/cli', version: TOOL_VERSION, description: 'Connects coding agents to TeamBus, the shared memory of a team',
  license: 'MIT',
  homepage: 'https://teambus.dev', repository: { type: 'git', url: 'git+https://github.com/teambus/cli.git', directory: 'packages/cli' },
  type: 'module', bin: { teambus: 'dist/start.js' }, engines: { node: '>=22.13' }, files: ['dist', 'THIRD-PARTY.txt'], dependencies: { [KEYRING]: dependencies[KEYRING] },
}, null, 2)}\n`);
