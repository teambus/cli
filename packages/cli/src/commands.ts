import {
  agentSchema, isOlder, TOOL_VERSION, pairingResultSchema, pairingStartedSchema, projectListSchema, type Agent, type PairingStarted, type Project,
} from '@teambus/protocol/agent';
import { resolve } from 'node:path';
import { z } from 'zod';
import { clientFor, Refused, serverAddress, Unreachable, type Client } from './client.js';
import { NoAddress, type Repository } from './git.js';
import { Problem } from './problem.js';
import type { ReportQueue, Waiting } from './queue.js';
import { heldBack, withPlace } from './rules.js';
import type { SecretStore } from './secrets.js';
import type { SettingsFile } from './settings.js';

export { Problem };

export interface Tools {
  store: SecretStore;
  settings: SettingsFile;
  env: NodeJS.ProcessEnv;
  fetch: typeof fetch;
  repositoryOf: (folder: string) => Promise<Repository>;
  branchOf: (folder: string) => Promise<string | undefined>;
  folder: string;
  print: (line: string) => void;
  /** Missing if nobody can answer, for example in a script. */
  ask?: ((question: string) => Promise<string>) | undefined;
  wait: (seconds: number) => Promise<void>;
  now: () => number;
}

export const DEFAULT_SERVER = 'https://app.teambus.dev';
const nothing = z.undefined();
/** Names come from other people, and could move the cursor or hide text. */
export const plain = (text: string) => text.replace(/\p{C}/gu, '');
/** For agents. As a quoted string without `<`, it cannot look like a sentence of ours or end a block. */
export const quote = (text: string) => JSON.stringify(plain(text.replace(/\s+/g, ' '))).replaceAll('<', '\\u003c');
const MOST_NAMES = 10;

export interface Connection {
  server: string;
  token: string;
  /** From the environment, so there is nothing to store or remove. */
  fromEnv: boolean;
}

export async function findConnection({ store, settings, env }: Tools): Promise<Connection | undefined> {
  const { TEAMBUS_TOKEN: token, TEAMBUS_SERVER: address } = env;
  if (token) {
    const server = address && serverAddress(address);
    if (!server) throw new Problem('TEAMBUS_TOKEN is set, but TEAMBUS_SERVER is missing or no https address.');
    return { server, token, fromEnv: true };
  }
  const { server } = await settings.read();
  const stored = server && (await store.get(server));
  return stored ? { server, token: stored, fromEnv: false } : undefined;
}

export async function connect(tools: Tools) {
  const connection = await findConnection(tools);
  if (!connection) throw new Problem('This computer is not connected. Run: teambus pair');
  const client = clientFor(connection.server, tools.fetch);
  try {
    const agent = await client('GET', '/agent', agentSchema, { token: connection.token });
    if (agent.audience !== 'engineering') throw new Problem('This token is for reading products. An engineering token is needed here.');
    return { ...connection, client, agent };
  } catch (error) {
    if (error instanceof Refused && error.code === 'unauthorized') throw new Problem('The access of this computer has ended. Run: teambus pair');
    throw error;
  }
}

/** False if it may still be valid. */
async function endToken({ fetch }: Tools, server: string, token: string): Promise<boolean> {
  try {
    await clientFor(server, fetch)('DELETE', '/agent', nothing, { token });
    return true;
  } catch (error) {
    // Refused like this, it was not valid any more.
    return error instanceof Refused && error.code === 'unauthorized';
  }
}

export async function pair(tools: Tools, { server: wanted, name }: { server?: string | undefined; name: string }): Promise<void> {
  const { store, settings, env, print } = tools;
  if (env['TEAMBUS_TOKEN']) throw new Problem('TEAMBUS_TOKEN is set and would be used instead. Remove it first.');
  const before = await settings.read();
  const server = serverAddress(wanted ?? before.server ?? DEFAULT_SERVER);
  if (!server) throw new Problem('The server must be an address like https://teambus.example.com, without a path.');
  // Before anybody approves anything: a token that cannot be kept would be lost, but still valid.
  await store.set('test', 'test');
  await store.remove('test');

  const client = clientFor(server, tools.fetch);
  const pairing = await client('POST', '/pairings', pairingStartedSchema, { body: { deviceName: name, audience: 'engineering' } });
  print(`Open ${plain(pairing.approveAt)} and enter this code: ${plain(pairing.code)}`);
  print(`Approve it only if the page shows this name: ${name}`);
  const token = await waitForToken(tools, client, pairing);
  let old: string | undefined;
  let unused: string | undefined = token;
  let agent: Agent;
  try {
    agent = await client('GET', '/agent', agentSchema, { token });
    // Read only now: another process may have paired during the wait.
    await settings.update(async (current) => {
      old = await store.get(server);
      await store.set(server, token);
      unused = old;
      return { ...current, server, identity: { server, workspaceId: agent.workspace.id, memberId: agent.memberId } };
    });
  } finally {
    if (unused && !(await endToken(tools, server, unused))) {
      print('An earlier connection of this computer could not be ended and is still valid. End it in Team Bus.');
    }
  }
  if (before.server && before.server !== server && (await store.get(before.server))) {
    print(`The connection to ${plain(before.server)} stays valid. To end it: teambus unpair --server ${plain(before.server)}`);
  }
  print(`Connected to ${plain(agent.workspace.name)} as ${plain(agent.member)}, until ${agent.expiresAt.slice(0, 10)}.`);
}

async function waitForToken({ wait, now }: Tools, client: Client, { deviceCode, expiresIn, interval }: PairingStarted): Promise<string> {
  const end = now() + expiresIn * 1_000;
  let pause = interval;
  let mayBeLost = false;
  while (now() < end) {
    await wait(pause);
    try {
      const result = await client('POST', '/pairings/token', pairingResultSchema, { body: { deviceCode } });
      if (result.status === 'approved') return result.token;
      if (result.status === 'access_denied') throw new Problem('The request was denied.');
      if (result.status === 'expired_token') break;
      if (result.status === 'slow_down') pause += interval;
    } catch (error) {
      // A short outage must not end it. The person may already be approving.
      if (error instanceof Refused && error.code === 'rate_limited') pause = Math.max(pause, error.retryAfter ?? 0);
      else if (error instanceof Unreachable) mayBeLost = true;
      else throw error;
    }
  }
  throw new Problem(
    `The code has expired. Run: teambus pair${mayBeLost ? '\nIf it was approved, the connection may be listed in Team Bus without being used. End it there.' : ''}`,
  );
}

export type ActiveProject =
  | { status: 'chosen'; project: Project; projects: Project[]; repository: string | undefined; place: string }
  | { status: 'choice needed'; projects: Project[]; repository: string | undefined; choiceEnded: boolean }
  | { status: 'unavailable'; repository: string };

/** Where a choice is kept: per repository, so that it holds in every copy of it, or else per folder. */
const placeOf = (repository: string | undefined, folder: string) => repository ?? resolve(folder);

async function repositoryHere(tools: Tools): Promise<string | undefined> {
  const found = await tools.repositoryOf(tools.folder);
  if (found === 'unclear') throw new NoAddress('This repository has several remotes, and none is called origin. Team Bus cannot tell which one counts.');
  return found === 'none' ? undefined : found.address;
}

/** A build server works for one project, and nobody runs `teambus use` there. */
const choiceOfServer = ({ env }: Tools) => (env['TEAMBUS_TOKEN'] && env['TEAMBUS_PROJECT']) || undefined;

/** What is known about this folder without asking the server. */
export async function findChoice(tools: Tools, workspaceId: string) {
  const repository = await repositoryHere(tools);
  const place = placeOf(repository, tools.folder);
  return { repository, place, chosen: choiceOfServer(tools) ?? (await tools.settings.read()).projects[workspaceId]?.[place] };
}

/** Which project this folder is about. Never guessed: if it is not clear, the possible ones are returned. */
export async function findProject(tools: Tools, { client, agent, token }: { client: Client; agent: Agent; token: string }): Promise<ActiveProject> {
  const { repository, place, chosen } = await findChoice(tools, agent.workspace.id);
  let projects: Project[];
  try {
    const query = repository === undefined ? '?own=true' : `?repository=${encodeURIComponent(repository)}`;
    ({ projects } = await client('GET', `/workspaces/${agent.workspace.id}/projects${query}`, projectListSchema, { token }));
  } catch (error) {
    if (repository !== undefined && error instanceof Refused && error.code === 'repository_unavailable') return { status: 'unavailable', repository };
    throw error;
  }
  // Only a repository that belongs to one project makes it clear without a choice. An earlier choice is never replaced silently.
  const isClear = chosen === undefined && repository !== undefined && projects.length === 1;
  const project = isClear ? projects[0] : projects.find((item) => item.id === chosen);
  return project ? { status: 'chosen', project, projects, repository, place } : { status: 'choice needed', projects, repository, choiceEnded: chosen !== undefined };
}

const list = (projects: Project[]) => projects.map((project, index) => `  ${index + 1}. ${plain(project.name)}  ${project.id}`);

export async function status(tools: Tools, queue: ReportQueue): Promise<void> {
  const { print } = tools;
  const connection = await connect(tools);
  const { agent, server } = connection;
  const newest = agent.tool?.newest;
  print(`Version:    ${TOOL_VERSION}${newest && isOlder(TOOL_VERSION, newest) ? `. ${newest} is available. Run: teambus update` : ''}`);
  print(`Server:     ${server}${connection.fromEnv ? ' (from TEAMBUS_SERVER)' : ''}`);
  print(`Company:    ${plain(agent.workspace.name)}`);
  print(`Connected:  ${plain(agent.member)}, as "${plain(agent.name)}", until ${agent.expiresAt.slice(0, 10)}`);
  const stuck = await findStuck(tools, queue);
  if (stuck) print(stuck);
  if (!(await findChoice(tools, agent.workspace.id)).chosen) return print('Project:    none. Team Bus is not used in this folder. To use it: teambus use');
  const active = await findProject(tools, connection);
  print(`Repository: ${active.repository ? plain(active.repository) : 'none'}`);
  if (active.status === 'chosen') print(`Project:    ${plain(active.project.name)}`);
  else if (active.status === 'unavailable') print('Project:    none. This repository is not available to you in Team Bus. An admin has to add it or give access.');
  else if (!active.projects.length) print('Project:    none. You are in no project yet. Ask an admin.');
  else for (const line of [`Project:    ${active.choiceEnded ? 'the chosen one is not available to you any more' : 'not chosen'}. Run: teambus use NAME`, ...list(active.projects)]) print(line);
}

/** For an agent, which must not choose. */
export function choiceNeeded(projects: Project[]): string {
  if (!projects.length) return 'The user is in no Team Bus project yet. An admin has to add them.';
  const names = projects.slice(0, MOST_NAMES).map((project) => quote(project.name.slice(0, 100))).join(', ');
  const more = projects.length > MOST_NAMES ? `, and ${projects.length - MOST_NAMES} more` : '';
  return `It is not clear which project this folder belongs to. Do not choose yourself. Ask the user to run this here: teambus use "NAME". Then call start_session again. Possible: ${names}${more}.`;
}

/** Ends what `use` and `reporting on` started. Works without a connection. */
export async function useNone(tools: Tools): Promise<void> {
  if (choiceOfServer(tools)) throw new Problem('The project comes from TEAMBUS_PROJECT.');
  const { settings, print } = tools;
  const place = placeOf(await repositoryHere(tools), tools.folder);
  await settings.update((current) => {
    const without = (all: Record<string, Record<string, string>>) => Object.fromEntries(Object.entries(all).map(([key, places]) => [key, withPlace(places, place, undefined)]));
    return { ...current, projects: without(current.projects), agreed: without(current.agreed), reporting: without(current.reporting) };
  });
  print('Team Bus is no longer used here, and reports from here that are still waiting are not sent.');
}

/** Chooses the project for this repository or folder. */
export async function use(tools: Tools, wanted: string | undefined): Promise<void> {
  const { settings, print, ask } = tools;
  if (choiceOfServer(tools)) throw new Problem('The project comes from TEAMBUS_PROJECT.');
  const connection = await connect(tools);
  const active = await findProject(tools, connection);
  if (active.status === 'unavailable') throw new Problem('This repository is not available to you in Team Bus. An admin has to add it or give access.');
  const { repository, projects } = active;
  if (!projects.length) throw new Problem('You are in no project yet. Ask an admin.');
  // A repository of one project leaves nothing to choose.
  let answer = wanted ?? (repository !== undefined && projects.length === 1 ? projects[0]!.id : undefined);
  if (answer === undefined) {
    for (const line of list(projects)) print(line);
    if (!ask) throw new Problem('Say which one: teambus use NAME');
    answer = projects[Number(await ask('Number of the project: ')) - 1]?.id;
  }
  const matching = projects.filter((item) => item.id === answer || item.name.toLowerCase() === answer?.toLowerCase());
  if (matching.length > 1) throw new Problem('Several projects have this name. Use the ID that teambus status shows.');
  const [project] = matching;
  if (!project) throw new Problem(repository ? 'This repository belongs to no project of yours with that name.' : 'You are in no project with that name.');
  const { id } = connection.agent.workspace;
  const place = placeOf(repository, tools.folder);
  await settings.update((current) => ({ ...current, projects: { ...current.projects, [id]: { ...current.projects[id], [place]: project.id } } }));
  print(`${repository ? plain(repository) : 'This folder'} now belongs to: ${plain(project.name)}`);
  print('Agents can read here what Team Bus knows. For that, it gets the address of the repository, the branch, the name of the task, and search words.');
  print('To see or change whether agents may also report: teambus reporting');
  print('To stop using it here: teambus use --none');
}

interface Identity {
  server: string;
  workspaceId: string;
  memberId: string;
}
export const isSamePerson = (one: Identity, other: Identity) =>
  one.server === other.server && one.workspaceId === other.workspaceId && one.memberId === other.memberId;

/** Why a waiting report will not arrive by itself. Undefined if it will. */
async function reasonOf(tools: Tools, { origin, observation, problem }: Waiting, identity: Identity | undefined): Promise<string | undefined> {
  if (problem) return `refused: ${problem.message}`;
  if (identity && !isSamePerson(origin, identity)) return 'waiting: It belongs to another person, company, or server than this computer is connected to now.';
  const reason = await heldBack(tools, origin, observation);
  return reason && `held back: ${reason}`;
}

/** What the user should know about reports that will not arrive by themselves. */
export async function findStuck(tools: Tools, queue: ReportQueue): Promise<string | undefined> {
  const { items, unreadable } = await queue.list();
  const { identity } = await tools.settings.read();
  const reasons = await Promise.all(items.map((item) => reasonOf(tools, item, identity)));
  const stuck = unreadable + reasons.filter(Boolean).length;
  return stuck ? `Earlier reports that were refused or cannot be sent: ${stuck}. To see why: teambus queue` : undefined;
}

/** Shows the reports that have not arrived yet, or removes them. */
export async function showQueue(tools: Tools, queue: ReportQueue, action: string | undefined): Promise<void> {
  const { print, settings } = tools;
  if (action !== undefined && action !== 'clear') throw new Problem('Say teambus queue, or teambus queue clear');
  if (action === 'clear') {
    const removed = await queue.whileSending(async () => {
      const { items, unreadable } = await queue.list();
      await queue.clear();
      return items.length + unreadable;
    });
    if (removed === undefined) throw new Problem('Reports are being sent right now. Try again in a moment.');
    return print(`Removed: ${removed}. They were not sent.`);
  }
  const { items, unreadable } = await queue.list();
  const { identity } = await settings.read();
  if (!items.length && !unreadable) return print('No reports are waiting.');
  for (const item of items) {
    const { savedAt, observation } = item;
    print(`${new Date(savedAt).toISOString()}  ${plain((await reasonOf(tools, item, identity)) ?? 'waiting')}`);
    print(`  ${plain(observation.content.replace(/\s+/g, ' '))}`);
  }
  if (unreadable) print(`Not readable: ${unreadable}. The key in the credential store is missing or another one.`);
  print('Waiting reports without a reason are sent while an agent uses Team Bus. To remove all of them: teambus queue clear');
}

/** Ends the connection. `onlyHere` is for a server that does not exist any more. */
export async function unpair(tools: Tools, { server: wanted, onlyHere }: { server?: string | undefined; onlyHere?: boolean | undefined } = {}): Promise<void> {
  const { store, settings, env, print } = tools;
  if (env['TEAMBUS_TOKEN']) throw new Problem('The token comes from TEAMBUS_TOKEN. Remove it there, and end it in Team Bus.');
  // With an address given, it works without the settings, too.
  const server = wanted === undefined ? (await settings.read()).server : serverAddress(wanted);
  const token = server && (await store.get(server));
  if (!token) throw new Problem('This computer is not connected.');
  const ended = !onlyHere && (await endToken(tools, server, token));
  if (!ended && !onlyHere) {
    throw new Problem('Team Bus did not end the access, so nothing was changed. Try again later. To forget it only on this computer: teambus unpair --only-here');
  }
  await store.remove(server);
  print(ended ? 'This computer is no longer connected.' : 'Removed from this computer only. The access is still valid until it is ended in Team Bus.');
}
