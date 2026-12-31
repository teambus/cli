import {
  askResultSchema, askSchema, errorMessages, intentResultSchema, intentSchema, ratingResultSchema, evidenceOf, findSecret, observationSchema, problemOf, reportResultSchema, sessionResultSchema, sessionStartSchema, settlementSchema, settleResultSchema, sourceCheckResultSchema, sourceCheckSchema, type Ask, type AskResult, type Intent, type IntentResult, type Observation, type ReportResult, type Settlement, type SettleResult, type SourceCheck, type SourceCheckResult,
  handOverResultSchema, handOverSchema, handoverResultSchema, handoverSettlementSchema, type HandOver, type HandOverResult, type HandoverResult, type HandoverSettlement, type readingTools,
} from '@teambus/protocol/agent';
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { z } from 'zod';
import { Failed, Refused, Unreachable } from './client.js';
import { comparingClocks } from './clock.js';
import { choiceNeeded, connect, findChoice, findConnection, findProject, findStuck, isSamePerson, plain, Problem, type Tools } from './commands.js';
import { AGREE_AGAIN, checkUsedHere, REPORTING_OFF } from './consent.js';
import { QueueFull, type Origin, type ReportQueue, type Waiting } from './queue.js';
import { heldBack, isIgnored, mayReport, mustAgreeAgain } from './rules.js';
import { NoSecretStore } from './secrets.js';

type Connection = Awaited<ReturnType<typeof connect>>;
type ReadingTool = keyof typeof readingTools;
/** What became of a report in one round: it arrived, it was refused, or why it still waits. */
type Outcome = (Omit<ReportResult, 'id'> & { id?: string }) | Refused | string;

/** How long an agent waits for a report to arrive. After that it goes on in the background. */
const PATIENCE_MS = 5_000;
const PAUSE_MS = 200;
const DIRECT_TRIES = 3;
/** So that one round ends well before others would take its lock for abandoned. */
const ROUND_MS = 30_000;

export const UNKNOWN =
  'What Team Bus knows about this project is not available. Go on with your work, but do not assume that there are no blockers or decisions, and tell the user.';
const OFFLINE = `Team Bus cannot be reached. ${UNKNOWN}`;
const IGNORED = 'Not shared: it contains something that the file .teambusignore of this repository holds back. Do not try it in other words.';
const NOT_SENT = 'Not sent: Team Bus cannot be reached, and requests are not kept for later. Tell the user, so that they can ask the person another way.';
const NOT_SETTLED = 'Nothing was changed: Team Bus cannot be reached. Tell the user, and try it again later.';
const NO_REQUESTS = 'Not sent: Team Bus does not know this session any more, or its server is too old for requests. Call start_session again and try it once more. If that fails, tell the user.';
const NOT_HANDED_OVER = 'Not sent: Team Bus cannot be reached, and handovers are not kept for later. Tell the user, so that they can reach the person another way.';
const NO_HANDOVERS = 'Not sent: Team Bus does not know this session or this handover any more, or its server is too old for handovers. Call start_session again and try it once more. If that fails, tell the user.';
const NOT_NOTED = 'Teammates were not told what you work on, and it is not known whether somebody works on the same: Team Bus cannot be reached. Go on with your work, and tell the user.';
const NO_INTENTS = 'Teammates were not told: Team Bus does not know this session any more, or its server is too old for this. Call start_session again and try it once more. If that fails, go on without it.';
const NOT_WITHDRAWN = `Reporting was turned off, but Team Bus could not yet remove what you work on, so nothing was read. Try it again soon. ${UNKNOWN}`;
const STOPPED = 'Team Bus is not used in this folder any more, or the address of its repository has changed. Go on without it. If the user wants it here, they can run: teambus use. After that, call start_session again.';
const OTHER_PERSON = 'This computer was connected to another company, person, or server. Call start_session again.';

const paths: Record<ReadingTool, (sessionId: string, input: Record<string, string>) => string> = {
  get_project_state: (id) => `/sessions/${id}/state`,
  search_memory: (id) => `/sessions/${id}/memory`,
  get_memory: (id, input) => `/sessions/${id}/memory/${input['id']}`,
  get_evidence: (id, input) => `/sessions/${id}/evidence/${input['ref']}`,
  get_handover: (id, input) => `/sessions/${id}/handovers/${input['id']}`,
  get_coordination_context: (id) => `/sessions/${id}/coordination`,
};

/** What an agent may hear about a failure. */
export function explain(error: unknown): string {
  if (error instanceof Unreachable) return `${error.message} ${UNKNOWN}`;
  if (error instanceof Refused) return error.code === 'unauthorized' ? 'The access of this computer has ended. Tell the user to run: teambus pair' : `${error.message} (${error.code})`;
  return error instanceof Problem ? error.message : 'Team Bus does not work on this computer right now. Tell the user to run: teambus status';
}

/** There was not even a connection, so nothing can have arrived. */
const wasRefusedAtOnce = (error: Unreachable) => {
  const { code } = ((error.cause as Error | undefined)?.cause ?? {}) as { code?: string };
  return code === 'ECONNREFUSED' || code === 'ENOTFOUND';
};

/** Between one agent and Team Bus: it knows the project of the folder, and keeps reports until they have arrived. */
export function createBridge(tools: Tools, queue: ReportQueue) {
  let origin: Origin | undefined;
  /** The user no longer wants it in this folder. Said again each time, until a start works. */
  let isStopped = false;
  let connection: Connection | undefined;
  let notBefore = 0;
  /** Sessions opened for reports of agents that started without a connection. */
  const opened = new Map<string, string>();
  /** The session whose work teammates see. */
  let shownWork: string | undefined;

  const { tools: comparing, ahead } = comparingClocks(tools);
  // A report dated too early could lose against what it corrects. The server names whole seconds, and a little late does no harm.
  const serverTime = (time: number) => new Date(time + (ahead() === undefined ? 0 : ahead()! + 1_000)).toISOString();

  /** The token is read every time, because the computer may be paired again while the agent runs. */
  async function online(): Promise<Connection> {
    const current = await findConnection(tools);
    if (connection && current?.token === connection.token && current.server === connection.server) return connection;
    connection = undefined;
    return (connection = await connect(comparing));
  }

  const isOf = (item: Origin, { server, agent }: Connection) => isSamePerson(item, { server, workspaceId: agent.workspace.id, memberId: agent.memberId });

  async function openSession({ client, agent, token }: Connection, from: Origin) {
    const { repository, branch, client: name, workItem, projectId } = from;
    const body = { projectId, repository, branch, client: name, workItem, capabilities: ['local-queue'] };
    return client('POST', `/workspaces/${agent.workspace.id}/sessions`, sessionResultSchema, { token, body });
  }

  async function start(workItem: string | undefined, clientName = '') {
    await withdrawWork();
    origin = undefined;
    await checkUsedHere(tools);
    const secret = findSecret(workItem);
    if (secret) throw new Problem(`${errorMessages.secret_found} It looks like ${secret}.`);
    if (workItem && (await isIgnored(tools.folder, workItem))) throw new Problem(IGNORED);
    // Anybody who can push may choose the name of a branch, and it is only a hint.
    const branch = sessionStartSchema.shape.branch.safeParse(await tools.branchOf(tools.folder)).data;
    const client = plain(clientName).trim().slice(0, 100) || 'unknown';
    const base = { key: randomUUID(), folder: tools.folder, client, ...(workItem ? { workItem } : {}), ...(branch && !findSecret(branch) && !(await isIgnored(tools.folder, branch)) ? { branch } : {}) };
    const attention = await findStuck(tools, queue);
    const more = attention ? { attention } : {};
    try {
      const current = await online();
      await checkUsedHere(tools, current.agent.workspace.id);
      const active = await findProject(tools, current);
      if (active.status === 'unavailable') throw new Problem(errorMessages.repository_unavailable);
      if (active.status === 'choice needed') throw new Problem(choiceNeeded(active.projects));
      const next: Origin = {
        ...base, place: active.place, server: current.server, workspaceId: current.agent.workspace.id, memberId: current.agent.memberId, repository: active.repository ?? null, projectId: active.project.id,
      };
      const { sessionId, sharedWithProductReaders } = await openSession(current, next);
      origin = { ...next, ...(sessionId ? { sessionId } : {}) };
      isStopped = false;
      return { status: 'started' as const, project: active.project, sharedWithProductReaders, reporting: await reportingOf(next), ...(await againOf(next)), ...more };
    } catch (error) {
      if (!(error instanceof Unreachable)) throw error;
    }
    const { server, identity } = await tools.settings.read();
    if (!identity || identity.server !== server || tools.env['TEAMBUS_TOKEN']) throw new Problem(OFFLINE);
    const { repository, place, chosen } = await findChoice(tools, identity.workspaceId);
    if (!chosen) throw new Problem(OFFLINE);
    origin = { ...base, ...identity, place, repository: repository ?? null, projectId: chosen };
    isStopped = false;
    return {
      status: 'offline' as const,
      // Not known now, so the careful answer.
      sharedWithProductReaders: true,
      reporting: await reportingOf(origin),
      next: [`${OFFLINE} If reporting is on, a report is kept on this computer and sent later.`, (await againOf(origin)).next].filter(Boolean).join(' '),
      ...more,
    };
  }

  const againOf = async (from: Origin): Promise<{ next?: string }> => ((await mustAgreeAgain(tools, from)) ? { next: `Tell the user: ${AGREE_AGAIN}` } : {});
  const reportingOf = async (from: Origin) => ((await mayReport(tools, from)) ? ('on' as const) : ('off' as const));

  /** The started session, if it still fits. */
  async function active(): Promise<Origin> {
    // Several calls can be here at the same time, and one of them may end the session.
    const from = origin;
    if (!from) {
      await withdrawWork();
      throw new Problem(isStopped ? STOPPED : 'Call start_session first.');
    }
    const end = () => void (origin === from && (origin = undefined));
    const { identity } = await tools.settings.read();
    if (!tools.env['TEAMBUS_TOKEN'] && identity && !isSamePerson(from, identity)) {
      end();
      throw new Problem(OTHER_PERSON);
    }
    const { chosen } = await findChoice(tools, from.workspaceId);
    if (chosen === from.projectId) return from;
    isStopped = chosen === undefined;
    end();
    await withdrawWork();
    throw new Problem(isStopped ? STOPPED : 'The user has chosen another project for this folder. Call start_session again. What you know about the earlier project does not belong there.');
  }

  /** Sends what is waiting, in order. `busy` means that somebody else is doing it. */
  async function send(): Promise<{ outcomes: Map<string, Outcome>; busy: boolean }> {
    const outcomes = new Map<string, Outcome>();
    // It could not be withdrawn when the session ended.
    if (!origin) await withdrawWork();
    if (tools.now() < notBefore || !(await queue.list()).items.some((item) => !item.problem)) return { outcomes, busy: false };
    const current = await online();
    const done = await queue.whileSending(async () => {
      const until = tools.now() + ROUND_MS;
      // Read again: another process may have sent some of them.
      for (const item of (await queue.list()).items) {
        if (tools.now() > until) break;
        if (item.problem || !isOf(item.origin, current) || (await heldBack(tools, item.origin, item.observation))) continue;
        const outcome = await sendOne(current, item);
        if (outcome === undefined) break;
        outcomes.set(item.observation.eventId, outcome);
      }
      return true;
    });
    return { outcomes, busy: !done };
  }

  /** Undefined if the server asked to wait. */
  async function sendOne(current: Connection, item: Waiting): Promise<Outcome | undefined> {
    try {
      const result = await deliver(current, item);
      await queue.remove(item);
      return result;
    } catch (error) {
      // Only this report is affected. The others must not wait for it.
      if (error instanceof Failed) return `${error.message} It is tried again.`;
      // The report is fine, only this program or its access is not.
      if (!(error instanceof Refused) || error.code === 'unauthorized' || error.code === 'tool_outdated') throw error;
      if (error.code === 'rate_limited') {
        notBefore = tools.now() + (error.retryAfter ?? 60) * 1_000;
        return undefined;
      }
      await queue.update({ ...item, problem: { code: error.code, message: error.message } });
      return error;
    }
  }

  async function deliver(current: Connection, item: Waiting): Promise<ReportResult> {
    const { origin: from } = item;
    let { observation } = item;
    let sessionId = from.sessionId ?? opened.get(from.key);
    if (!sessionId) {
      // Started without a connection.
      sessionId = await openSession(current, from).then((opening) => opening.sessionId, (error: unknown) => {
        throw error instanceof Refused && error.code === 'not_found' ? new Refused('not_found', 'The project is not available to you any more.', undefined) : error;
      });
      if (!sessionId) throw new Failed('Team Bus did not open a session.');
      opened.set(from.key, sessionId);
      if (origin?.key === from.key) origin = { ...origin, sessionId };
    }
    if (item.uncheckedTime && observation.observedAt) {
      observation = { ...observation, observedAt: serverTime(Date.parse(observation.observedAt)) };
    }
    return post(current, sessionId, observation);
  }

  async function post({ client, agent, token }: Connection, sessionId: string, observation: Observation): Promise<ReportResult> {
    try {
      return await client('POST', `/workspaces/${agent.workspace.id}/reports`, reportResultSchema, { token, body: { sessionId, observation } });
    } catch (error) {
      // The ID was made for this report alone, so it has arrived before.
      if (error instanceof Refused && error.code === 'report_id_used') return { id: observation.eventId, status: 'queued', evidence: evidenceOf(observation) };
      throw error;
    }
  }

  /** Sends until this report is settled. Somebody else may be sending, and may have taken it along. */
  async function settle(observation: Observation, isOver: () => boolean): Promise<Outcome | undefined> {
    const started = Date.now();
    const { eventId } = observation;
    for (;;) {
      const { outcomes, busy } = await send();
      const outcome = outcomes.get(eventId);
      if (outcome !== undefined) return outcome;
      // Also if nobody is sending now: somebody may have taken it along just before.
      const { items, unreadable } = await queue.list();
      const kept = items.find((item) => item.observation.eventId === eventId);
      if (!kept && (unreadable || (await queue.clearedAt()) >= started)) return 'It may have been removed from the queue. Tell the user to run: teambus queue';
      if (!kept) return { status: 'queued', evidence: evidenceOf(observation) };
      if (kept.problem) return new Refused(kept.problem.code, kept.problem.message, undefined);
      if (!busy || isOver()) return undefined;
      await sleep(PAUSE_MS);
    }
  }

  async function report(input: Omit<Observation, 'eventId'>) {
    const from = await active();
    // Without a time of its own it counts from now, even if it is sent much later.
    const parsed = observationSchema.safeParse({ ...input, eventId: randomUUID(), observedAt: input.observedAt ?? serverTime(tools.now()) });
    if (!parsed.success) throw new Problem(`Not saved. Correct this and report it again. ${parsed.error.issues.map(({ path, message }) => `${path.join('.')}: ${message}`).join('. ')}`);
    const observation = parsed.data;
    const evidence = evidenceOf(observation);
    if ((await reportingOf(from)) === 'off') throw new Problem(REPORTING_OFF);
    // Before anything is stored, even encrypted.
    if (await isIgnored(tools.folder, observation)) throw new Problem(IGNORED);
    const problem = problemOf(observation);
    if (problem) throw new Refused(problem.code, [errorMessages[problem.code], problem.detail].filter(Boolean).join(' '), undefined);
    const item = { origin: from, observation, ...(!input.observedAt && ahead() === undefined ? { uncheckedTime: true } : {}) };
    try {
      await queue.add(item);
    } catch (error) {
      if (error instanceof QueueFull) throw new Problem('Not saved: too many reports are waiting on this computer. Tell the user to run: teambus queue');
      if (!(error instanceof NoSecretStore)) throw error;
      return sendOnly({ ...item, savedAt: tools.now() });
    }

    let isOver = false;
    const settled = settle(observation, () => isOver).catch((error: unknown) => (error instanceof Unreachable ? 'It is sent when Team Bus answers again.' : explain(error)));
    const outcome = await Promise.race([settled, sleep(PATIENCE_MS, undefined, { ref: false })]);
    isOver = true;
    if (outcome instanceof Refused) {
      // The agent hears it now and can correct it, so nothing has to be kept.
      const kept = (await queue.list()).items.find((other) => other.observation.eventId === observation.eventId);
      if (kept) await queue.remove(kept);
      throw outcome;
    }
    if (typeof outcome === 'object') return outcome;
    // The report is safe, so trouble here must not sound as if it was not.
    const attention = await findStuck(tools, queue).catch(() => undefined);
    return {
      status: 'waiting' as const, evidence, note: `Not confirmed yet. Do not report it again. ${outcome ?? 'It is sent as soon as Team Bus accepts it.'}`,
      ...(attention ? { attention } : {}),
    };
  }

  /** Without a credential store nothing can be encrypted, so nothing is kept. */
  async function sendOnly(item: Waiting): Promise<ReportResult> {
    const { origin: from, observation } = item;
    const notSaved = 'Not saved: Team Bus cannot be reached, and this computer cannot keep reports. Call start_session again later, and report it then.';
    let current: Connection;
    try {
      current = await online();
    } catch (error) {
      throw error instanceof Unreachable ? new Problem(notSaved) : error;
    }
    if (!isOf(from, current)) throw new Problem(OTHER_PERSON);
    if (!from.sessionId) throw new Problem(notSaved);
    let mayHaveArrived = false;
    for (let attempt = 1; attempt <= DIRECT_TRIES; attempt += 1) {
      try {
        // Always the same report with the same ID, so it is stored once.
        return await post(current, from.sessionId, observation);
      } catch (error) {
        if (!(error instanceof Unreachable)) {
          // Refused now, but an earlier try may have been accepted.
          if (mayHaveArrived) break;
          throw error;
        }
        mayHaveArrived ||= !wasRefusedAtOnce(error);
      }
    }
    throw new Problem(mayHaveArrived ? 'It is not known whether the report arrived. Do not report it again. Tell the user.' : notSaved);
  }

  /** Never kept for later: teammates have to know it now or not at all. */
  async function reportIntent(input: Intent): Promise<IntentResult> {
    const from = await active();
    const parsed = intentSchema.safeParse(input);
    if (!parsed.success) throw new Problem(`Not sent. Correct this and call it again. ${issuesOf(parsed.error)}`);
    // Also as it was written, and as folders: tidying a path must not hide anything from these checks.
    await checkText(from, { ...parsed.data, paths: [...(input.paths ?? []), ...parsed.data.paths.map((path) => `${path}/`)] });
    const { current: { client, agent, token }, sessionId } = await ownSession(from, NOT_NOTED);
    // Also if the answer is lost, it may have arrived.
    shownWork = sessionId;
    try {
      return await client('PUT', `/workspaces/${agent.workspace.id}/sessions/${sessionId}/intent`, intentResultSchema, { token, body: parsed.data });
    } catch (error) {
      if (error instanceof Refused && error.code === 'not_found') throw new Problem(NO_INTENTS);
      throw error instanceof Unreachable ? new Problem(NOT_NOTED) : error;
    }
  }

  async function endIntent(): Promise<IntentResult> {
    const { current: { client, agent, token }, sessionId } = await ownSession(await active());
    const result = await client('DELETE', `/workspaces/${agent.workspace.id}/sessions/${sessionId}/intent`, intentResultSchema, { token });
    shownWork = undefined;
    return result;
  }

  async function rateOverlap({ id, useful }: { id: string; useful: boolean }) {
    const from = await active();
    if ((await reportingOf(from)) === 'off') throw new Problem(REPORTING_OFF);
    const { current: { client, agent, token } } = await ownSession(from);
    return client('POST', `/workspaces/${agent.workspace.id}/overlaps/${id}/rating`, ratingResultSchema, { token, body: { useful } });
  }

  /** When a new session begins, or the user has turned reporting off. False if teammates may still see the work. */
  async function withdrawWork(): Promise<boolean> {
    if (!shownWork || !connection) return true;
    const { client, agent, token } = connection;
    try {
      await client('DELETE', `/workspaces/${agent.workspace.id}/sessions/${shownWork}/intent`, intentResultSchema, { token });
    } catch (error) {
      // Not theirs any more, or gone.
      if (!(error instanceof Refused && error.code === 'not_found')) return false;
    }
    shownWork = undefined;
    return true;
  }

  /** Never kept for later: by then it would be out of date. */
  async function checkSource(input: SourceCheck): Promise<SourceCheckResult> {
    const from = await active();
    const parsed = sourceCheckSchema.safeParse(input);
    if (!parsed.success) throw new Problem(`Not sent. Correct this and call it again. ${parsed.error.issues.map(({ path, message }) => `${path.join('.')}: ${message}`).join('. ')}`);
    const check = parsed.data;
    await checkText(from, check);
    const { current, sessionId } = await ownSession(from);
    const { client, agent, token } = current;
    return client('POST', `/workspaces/${agent.workspace.id}/source-checks`, sourceCheckResultSchema, { token, body: { sessionId, check } });
  }

  /** What the agent wrote may be shared from here. */
  async function checkText(from: Origin, value: object): Promise<void> {
    if ((await reportingOf(from)) === 'off') throw new Problem(REPORTING_OFF);
    const secret = findSecret(value);
    if (secret) throw new Problem(`${errorMessages.secret_found} It looks like ${secret}.`);
    if (await isIgnored(tools.folder, value)) throw new Problem(IGNORED);
  }
  const issuesOf = (error: z.ZodError) => error.issues.map(({ path, message }) => `${path.join('.')}: ${message}`).join('. ');

  /** Never kept for later: the user has to choose the person, and hear at once if it did not arrive. */
  async function ask(input: Omit<Ask, 'eventId'>): Promise<AskResult> {
    const from = await active();
    const parsed = askSchema.safeParse({ ...input, eventId: randomUUID() });
    if (!parsed.success) throw new Problem(`Not sent. Correct this and call it again. ${issuesOf(parsed.error)}`);
    await checkText(from, parsed.data);
    const { current: { client, agent, token }, sessionId } = await ownSession(from, NOT_SENT);
    return sendOnce(() => client('POST', `/workspaces/${agent.workspace.id}/requests`, askResultSchema, { token, body: { sessionId, request: parsed.data } }), {
      notFound: NO_REQUESTS, notSent: NOT_SENT, unknown: 'It is not known whether the request arrived. Tell the user, and look at get_coordination_context before you send it again.',
    });
  }

  async function handOver(input: Omit<HandOver, 'eventId'>): Promise<HandOverResult> {
    const from = await active();
    const parsed = handOverSchema.safeParse({ ...input, eventId: randomUUID() });
    if (!parsed.success) throw new Problem(`Not sent. Correct this and call it again. ${issuesOf(parsed.error)}`);
    await checkText(from, parsed.data);
    const problem = problemOf(parsed.data.packet);
    if (problem) throw new Problem([errorMessages[problem.code], problem.detail].filter(Boolean).join(' '));
    const { current: { client, agent, token }, sessionId } = await ownSession(from, NOT_HANDED_OVER);
    return sendOnce(() => client('POST', `/workspaces/${agent.workspace.id}/handovers`, handOverResultSchema, { token, body: { sessionId, handover: parsed.data } }), {
      notFound: NO_HANDOVERS, notSent: NOT_HANDED_OVER, unknown: 'It is not known whether the handover arrived. Tell the user, and look at get_coordination_context before you send it again.',
    });
  }

  /** The body has one ID for all tries, so it is stored once. */
  async function sendOnce<T>(post: () => Promise<T>, say: { notFound: string; notSent: string; unknown: string }): Promise<T> {
    let mayHaveArrived = false;
    for (let attempt = 1; attempt <= DIRECT_TRIES; attempt += 1) {
      try {
        return await post();
      } catch (error) {
        if (!(error instanceof Unreachable)) {
          // Refused now, but an earlier try may have been accepted.
          if (mayHaveArrived) break;
          throw error instanceof Refused && error.code === 'not_found' ? new Problem(say.notFound) : error;
        }
        mayHaveArrived ||= !wasRefusedAtOnce(error);
      }
    }
    throw new Problem(mayHaveArrived ? say.unknown : say.notSent);
  }

  async function settleRequest({ id, ...input }: Settlement & { id: string }): Promise<SettleResult> {
    const from = await active();
    const parsed = settlementSchema.safeParse(input);
    if (!parsed.success) throw new Problem(`Not settled. Correct this and call it again. ${issuesOf(parsed.error)}`);
    await checkText(from, parsed.data);
    const { current: { client, agent, token }, sessionId } = await ownSession(from, NOT_SETTLED);
    try {
      return await client('POST', `/workspaces/${agent.workspace.id}/sessions/${sessionId}/requests/${id}/settlement`, settleResultSchema, { token, body: parsed.data });
    } catch (error) {
      if (!(error instanceof Unreachable)) throw error;
      throw new Problem(wasRefusedAtOnce(error) ? NOT_SETTLED : 'It is not known whether this arrived. Call settle_request again with exactly the same input: that is safe. If it fails again, tell the user.');
    }
  }

  async function settleHandover({ id, ...input }: HandoverSettlement & { id: string }): Promise<HandoverResult> {
    const from = await active();
    const parsed = handoverSettlementSchema.safeParse(input);
    if (!parsed.success) throw new Problem(`Nothing was changed. Correct this and call it again. ${issuesOf(parsed.error)}`);
    await checkText(from, parsed.data);
    const { current: { client, agent, token }, sessionId } = await ownSession(from, NOT_SETTLED);
    try {
      return await client('POST', `/workspaces/${agent.workspace.id}/sessions/${sessionId}/handovers/${id}/settlement`, handoverResultSchema, { token, body: parsed.data });
    } catch (error) {
      if (!(error instanceof Unreachable)) throw error;
      throw new Problem(wasRefusedAtOnce(error) ? NOT_SETTLED : 'It is not known whether this arrived. Call settle_handover again with exactly the same input: that is safe. If it fails again, tell the user.');
    }
  }

  /** The connection and the session, if both still belong to the person who started. */
  async function ownSession(from: Origin, offline?: string): Promise<{ current: Connection; sessionId: string }> {
    const current = await online().catch((error: unknown) => {
      throw offline && error instanceof Unreachable ? new Problem(offline) : error;
    });
    if (!isOf(from, current)) {
      origin = undefined;
      throw new Problem(OTHER_PERSON);
    }
    // It started without a connection. What applies now has to be found out like at the start.
    if (!from.sessionId) throw new Problem('Team Bus may be available again. Call start_session again first.');
    return { current, sessionId: from.sessionId };
  }

  async function read<T extends z.ZodObject>(name: ReadingTool, schema: T, input: Record<string, unknown>): Promise<z.output<T>> {
    const from = await active();
    // Reading would keep the work of the session alive.
    if ((await reportingOf(from)) === 'off' && !(await withdrawWork())) throw new Problem(NOT_WITHDRAWN);
    const { current, sessionId } = await ownSession(from);
    // Search words are written by the agent, too.
    const secret = findSecret(input);
    if (secret) throw new Problem(`${errorMessages.secret_found} It looks like ${secret}.`);
    if (await isIgnored(tools.folder, input)) throw new Problem(IGNORED);
    const values = Object.fromEntries(Object.entries(input).filter((entry): entry is [string, string] => typeof entry[1] === 'string'));
    const query = new URLSearchParams(values).toString();
    const { client, agent, token } = current;
    return client('GET', `/workspaces/${agent.workspace.id}${paths[name](sessionId, values)}${query && `?${query}`}`, schema, { token });
  }

  async function end(): Promise<void> {
    if (!connection) return;
    const { client, agent, token } = connection;
    // Those for reports of agents that are gone, too.
    const mine = new Set([...(origin?.sessionId ? [origin.sessionId] : []), ...(shownWork ? [shownWork] : []), ...opened.values()]);
    await Promise.all([...mine].map((id) => client('POST', `/workspaces/${agent.workspace.id}/sessions/${id}/end`, z.undefined(), { token })));
  }

  return { start, report, checkSource, ask, settleRequest, handOver, settleHandover, reportIntent, endIntent, rateOverlap, read, send, end };
}
export type Bridge = ReturnType<typeof createBridge>;
