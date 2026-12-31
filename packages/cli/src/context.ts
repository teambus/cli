import { errorMessages, handoverListSchema, overlapListSchema, projectStateSchema, requestListSchema, type HandoverList, type Overlap, type ProjectState, type RequestList } from '@teambus/protocol/agent';
import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { z } from 'zod';
import { isCritical, notUsedBlock, stateBlock, unavailableBlock } from './block.js';
import { explain, UNKNOWN } from './bridge.js';
import { Refused, Unreachable } from './client.js';
import { comparingClocks } from './clock.js';
import { choiceNeeded, connect, findProject, Problem, type Tools } from './commands.js';
import { AGREE_AGAIN, checkUsedHere, NotUsedHere } from './consent.js';
import { replaceFile } from './files.js';
import { mayReport, mustAgreeAgain } from './rules.js';

/** An agent waits for this before it starts to work, so it must not take long. */
const PATIENCE_MS = 4_000;
/** Before every prompt, somebody is waiting. */
const PROMPT_PATIENCE_MS = 2_000;
/** The first page is enough, unless it ends within what matters most. */
const MOST_PAGES = 4;
const KEEP_MS = 14 * 24 * 3_600_000;

/** What an agent was shown last. Never what it said, so nothing old can be shown again. */
const shownSchema = z.object({ mark: z.string(), at: z.number() });
/** During an outage, not every prompt has to wait for it again. */
const OUTAGE_MS = 60_000;

function memoryOf(folder: string, session: string) {
  const place = join(folder, 'shown');
  const path = join(place, `${createHash('sha256').update(session).digest('hex')}.json`);
  return {
    read: () => readFile(path, 'utf8').then((text) => shownSchema.parse(JSON.parse(text)), () => undefined),
    async write(mark: string, at: number): Promise<void> {
      try {
        await mkdir(place, { recursive: true, mode: 0o700 });
        await replaceFile(path, JSON.stringify({ mark, at }));
      } catch {
        // Better shown twice than an old mark that hides a change.
        await rm(path, { force: true });
        return;
      }
      for (const name of await readdir(place)) {
        const age = Date.now() - (await stat(join(place, name)).then((found) => found.mtimeMs, () => Date.now()));
        if (age > KEEP_MS) await rm(join(place, name), { force: true });
      }
    },
  };
}

const OUTAGE = 'unavailable';

interface Shown {
  block: string;
  /** Changes whenever an agent should see the block again. */
  mark: string;
}

/** Changes only with what the block shows: not when the user sends a request, or when somebody has received one. */
const markOf = (requests: RequestList | 'unknown') => {
  if (requests === 'unknown') return requests;
  const { toYou, fromYou, nextCursor } = requests;
  return createHash('sha256').update(JSON.stringify([nextCursor, ...[...toYou, ...fromYou.filter(({ status, cannotReceive }) => status !== 'open' || cannotReceive)].map(({ id, status, isOld, cannotReceive }) => [id, status, isOld, cannotReceive])])).digest('hex').slice(0, 16);
};

/** Not when the user corrects or sends one: they know that. */
const markOfHandovers = (handovers: HandoverList | 'unknown') => {
  if (handovers === 'unknown') return handovers;
  const { toYou, fromYou, nextCursor } = handovers;
  return createHash('sha256').update(JSON.stringify([
    nextCursor, toYou.map(({ id, status, version, isOld, cannotReceive }) => [id, status, version, isOld, cannotReceive]),
    fromYou.filter(({ status, cannotReceive }) => status !== 'open' || cannotReceive).map(({ id, status, cannotReceive }) => [id, status, cannotReceive]),
  ])).digest('hex').slice(0, 16);
};

/** Not with every change of a goal: only who, and because of what. */
const markOfOverlaps = (overlaps: Overlap[] | 'unknown') =>
  overlaps === 'unknown' ? overlaps : createHash('sha256').update(JSON.stringify(overlaps.map(({ id, sameTicket, samePaths }) => [id, sameTicket, samePaths]))).digest('hex').slice(0, 16);

async function readContext(given: Tools): Promise<Shown> {
  const { tools, ahead } = comparingClocks(given);
  const now = () => new Date(tools.now() + (ahead() ?? 0));
  try {
    await checkUsedHere(tools);
    const connection = await connect(tools);
    await checkUsedHere(tools, connection.agent.workspace.id);
    const { client, agent, token } = connection;
    const active = await findProject(tools, connection);
    if (active.status === 'unavailable') throw new Problem(errorMessages.repository_unavailable);
    if (active.status === 'choice needed') throw new Problem(choiceNeeded(active.projects));
    const pageAfter = (cursor?: string) =>
      client('GET', `/workspaces/${agent.workspace.id}/projects/${active.project.id}/state${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''}`, projectStateSchema, { token });
    const [first, requests, overlaps, handovers] = await Promise.all([
      pageAfter(),
      // A server from before there were requests answers `not_found`.
      client('GET', `/workspaces/${agent.workspace.id}/projects/${active.project.id}/requests`, requestListSchema, { token }).catch((error: unknown): RequestList | 'unknown' =>
        // The state matters more, so trouble here must not hide it.
        (error instanceof Refused && error.code === 'not_found' ? { notice: '', toYou: [], fromYou: [] } : 'unknown')),
      client('GET', `/workspaces/${agent.workspace.id}/projects/${active.project.id}/overlaps`, overlapListSchema, { token }).then(({ overlaps: found }) => found, (error: unknown): Overlap[] | 'unknown' =>
        (error instanceof Refused && error.code === 'not_found' ? [] : 'unknown')),
      client('GET', `/workspaces/${agent.workspace.id}/projects/${active.project.id}/handovers`, handoverListSchema, { token }).catch((error: unknown): HandoverList | 'unknown' =>
        (error instanceof Refused && error.code === 'not_found' ? { notice: '', toYou: [], fromYou: [] } : 'unknown')),
    ]);
    const entries: ProjectState['entries'] = [...first.entries];
    let next = first.nextCursor;
    for (let page = 2; next && page <= MOST_PAGES && isCritical(entries.at(-1)!); page += 1) {
      let more: ProjectState;
      try {
        more = await pageAfter(next);
      } catch (error) {
        // What is known already is worth more than nothing. The block says that it is not complete.
        if (error instanceof Unreachable) break;
        throw error;
      }
      // Something changed in between. What was read so far is said to be incomplete.
      if (more.version !== first.version) break;
      entries.push(...more.entries);
      next = more.nextCursor;
    }
    const where = { memberId: agent.memberId, place: active.place, projectId: active.project.id };
    const reports = await mayReport(tools, where);
    const note = (await mustAgreeAgain(tools, where)) ? `Tell the user: ${AGREE_AGAIN}` : undefined;
    const identity = [connection.server, agent.workspace.id, agent.memberId, active.project.id, first.project.name, reports].join(' ');
    return { block: stateBlock({ project: first.project, entries }, !next, now(), reports, requests, overlaps, handovers, note), mark: `${identity} ${first.version} ${markOf(requests)} ${markOfOverlaps(overlaps)} ${markOfHandovers(handovers)}` };
  } catch (error) {
    if (error instanceof NotUsedHere) return { block: notUsedBlock(error.message, now()), mark: 'not used' };
    return unavailable(explain(error), now());
  }
}

const unavailable = (reason: string, time: Date): Shown => ({
  block: unavailableBlock(reason, time), mark: `${OUTAGE} ${createHash('sha256').update(reason).digest('hex')}`,
});

const hookInput = z.object({ session_id: z.string().min(1), hook_event_name: z.string() });

/** What Claude Code tells a hook. It includes the prompt, which is not taken over. */
export function hookOptions(text: string): { session?: string; onlyChanged?: boolean } {
  try {
    const { session_id: session, hook_event_name: event } = hookInput.parse(JSON.parse(text));
    return { session, onlyChanged: event === 'UserPromptSubmit' };
  } catch {
    // Better said twice than not at all.
    return {};
  }
}

/** Prints what an agent should know now. With a session and `onlyChanged`, nothing if it has seen the same before. */
export async function showContext(tools: Tools, folder: string, { session, onlyChanged }: { session?: string | undefined; onlyChanged?: boolean | undefined }): Promise<void> {
  const memory = session ? memoryOf(folder, session) : undefined;
  const before = await memory?.read();
  if (onlyChanged && before?.mark.startsWith(OUTAGE) && Math.abs(tools.now() - before.at) < OUTAGE_MS) return;
  const patience = onlyChanged ? PROMPT_PATIENCE_MS : PATIENCE_MS;
  const end = AbortSignal.timeout(patience);
  // Several steps ask for it, and starting git takes a while on Windows.
  let repository: ReturnType<Tools['repositoryOf']> | undefined;
  const patient: Tools = {
    ...tools,
    repositoryOf: (place) => (repository ??= tools.repositoryOf(place)),
    fetch: (input, init) => tools.fetch(input, { ...init, signal: init?.signal ? AbortSignal.any([init.signal, end]) : end }),
  };
  // git or the credential store can hang, too.
  const late = sleep(patience + 500).then(() => unavailable(`Team Bus did not answer in time. ${UNKNOWN}`, new Date(tools.now())));
  const { block, mark } = await Promise.race([readContext(patient), late]);
  if (!onlyChanged || before?.mark !== mark) tools.print(block);
  await memory?.write(mark, tools.now()).catch(() => undefined);
}
