import { TOOL_VERSION } from '@teambus/protocol/agent';
import { hostname } from 'node:os';
import { createInterface } from 'node:readline/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { Refused, Unreachable } from './client.js';
import { pair, plain, Problem, showQueue, status, unpair, use, useNone, type Tools } from './commands.js';
import { reporting } from './consent.js';
import { hookOptions, showContext } from './context.js';
import { branchOf, repositoryOf } from './git.js';
import { serve } from './mcp.js';
import { hasStore, npmInstaller } from './npm.js';
import { reportQueue } from './queue.js';
import { NoSecretStore, systemStore } from './secrets.js';
import { settingsFile, settingsFolder } from './settings.js';
import { automatic, loadNext, offerUpdate, update, type Base } from './update.js';

const HELP = `teambus: connects this computer to Team Bus

  teambus pair [--server ADDRESS] [--name NAME]   Connect. Somebody has to approve it in the browser
  teambus status                                  Show the connection and the project of this folder
  teambus use [PROJECT | --none]                  Use Team Bus in this repository, or stop using it
  teambus reporting [on|off]                      Show or change whether agents may report from this repository
  teambus queue [clear]                           Show or remove reports that have not arrived yet
  teambus context [--hook]                        For agents: what currently applies in the project
  teambus mcp                                     For agents: the connection to Team Bus
  teambus update [VERSION | --auto on|off]        Install the newest or a certain version, or let it happen by itself
  teambus unpair [--server ADDRESS] [--only-here] End the connection`;

const print = (line: string) => void process.stdout.write(`${line}\n`);

async function ask(question: string): Promise<string> {
  const lines = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return await lines.question(question);
  } finally {
    lines.close();
  }
}

/** Without an end, it goes on with what it has. */
async function readInput(): Promise<string> {
  if (process.stdin.isTTY) return '';
  const parts: Buffer[] = [];
  const all = (async () => {
    for await (const part of process.stdin) parts.push(part as Buffer);
  })();
  await Promise.race([all.catch(() => undefined), sleep(1_000)]);
  return Buffer.concat(parts).toString();
}

const folder = settingsFolder(process.env);
const tools: Tools = {
  store: systemStore(), settings: settingsFile(folder), env: process.env, fetch, repositoryOf, branchOf,
  // Claude Code tells its servers the folder of the project. Where it starts them is not documented.
  folder: process.env['CLAUDE_PROJECT_DIR'] ?? process.cwd(), print,
  ask: process.stdin.isTTY ? ask : undefined, wait: (seconds) => sleep(seconds * 1_000), now: Date.now,
};

const queue = reportQueue(folder, tools.store);

/** Set by `start.ts`. */
const base: Base = { folder, version: process.env['TEAMBUS_BASE'] };
async function updating(version: string | undefined, auto: string | undefined, onlyLoad: boolean | undefined): Promise<void> {
  const installer = npmInstaller(folder);
  if (onlyLoad) return loadNext(tools, installer, base);
  return auto === undefined ? update(tools, installer, base, version) : automatic(tools, base, auto);
}

async function run(): Promise<void> {
  let parsed;
  try {
    parsed = parseArgs({ allowPositionals: true, options: { server: { type: 'string' }, name: { type: 'string' }, 'only-here': { type: 'boolean' }, session: { type: 'string' }, 'if-changed': { type: 'boolean' }, hook: { type: 'boolean' }, none: { type: 'boolean' }, auto: { type: 'string' }, load: { type: 'boolean' }, version: { type: 'boolean' }, help: { type: 'boolean', short: 'h' } } });
  } catch (error) {
    throw new Problem((error as Error).message);
  }
  const { values, positionals: [command, ...rest] } = parsed;
  if (values.version) return print(TOOL_VERSION);
  if (values.help || command === undefined || command === 'help') return print(HELP);
  if (rest.length > (['use', 'queue', 'reporting', 'update'].includes(command) ? 1 : 0)) throw new Problem('Too many words. Put a name with spaces in quotes.');
  switch (command) {
    case 'pair': return pair(tools, { server: values.server, name: plain(values.name ?? hostname()).trim().slice(0, 100) || 'Computer' });
    case 'status': return status(tools, queue);
    case 'use': return values.none ? useNone(tools) : use(tools, rest[0]);
    case 'reporting': return reporting(tools, rest[0]);
    case 'queue': return showQueue(tools, queue, rest[0]);
    case 'context':
      await showContext(tools, folder, values.hook ? hookOptions(await readInput()) : { session: values.session, onlyChanged: values['if-changed'] });
      // Something that hangs, such as the prompt of a credential store, must not keep the agent waiting.
      return void process.stdout.write('', () => process.exit(0));
    case 'mcp':
      void offerUpdate(tools, base, process.env['TEAMBUS_START']!).catch(() => undefined);
      return serve(tools, queue);
    case 'update': return updating(rest[0], values.auto, values.load);
    // Asked by an older version, before it hands over to this one.
    case 'self-test': return print(`${TOOL_VERSION} ${await hasStore()}`);
    case 'unpair': return unpair(tools, { server: values.server, onlyHere: values['only-here'] });
    default: throw new Problem(`There is no command "${plain(command)}". Run: teambus help`);
  }
}

try {
  await run();
} catch (error) {
  const isExpected = error instanceof Problem || error instanceof Refused || error instanceof Unreachable;
  const hint = error instanceof NoSecretStore ? ' On Linux it needs a running keyring, such as GNOME Keyring. Without one, set TEAMBUS_TOKEN and TEAMBUS_SERVER.' : '';
  const message = isExpected || error instanceof Error ? error.message : 'Something went wrong.';
  process.stderr.write(`${message.split('\n').map(plain).join('\n')}${hint}\n`);
  process.exitCode = 1;
}
