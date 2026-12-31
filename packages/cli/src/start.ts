#!/usr/bin/env node
import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { z } from 'zod';
import { settingsFolder } from './settings.js';
import { programOf } from './npm.js';
import { choose } from './versions.js';

// What npm puts on the computer starts here. It hands over to the version that `teambus update` chose, or to the one next to it.
const here = import.meta.dirname;
const own = join(here, 'main.js');
let program = own;
try {
  const { version: base } = z.object({ version: z.string() }).parse(JSON.parse(await readFile(join(here, '..', 'package.json'), 'utf8')));
  delete process.env['TEAMBUS_BASE'];
  const folder = settingsFolder(process.env);
  // With sudo it can be the folder of somebody else, who must not decide what runs as root.
  const isForeign = process.getuid?.() === 0 && (await stat(folder).then(({ uid }) => uid !== 0, () => false));
  // A copy of the repository has no version of its own, and always runs its own code.
  if (base !== '0.0.0' && !isForeign) {
    process.env['TEAMBUS_START'] = import.meta.filename;
    process.env['TEAMBUS_BASE'] = base;
  }
  // `update` always comes from npm's version, so that a broken one cannot stop its own replacement.
  if (process.env['TEAMBUS_BASE'] && process.argv[2] !== 'update') {
    const version = await choose(folder, base, process.argv[2] === 'mcp');
    if (version !== base) program = programOf(folder, version);
  }
} catch {
  // Without a place to write, for example on a build server, it works as npm installed it.
}
try {
  await import(pathToFileURL(program).href);
} catch (error) {
  if (program === own) throw error;
  await import(pathToFileURL(own).href);
}
