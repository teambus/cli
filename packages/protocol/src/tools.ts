import type { z } from 'zod';
import { fullHandoverSchema, handoverRequestSchema } from './handovers.js';
import type { ErrorCode } from './errors.js';
import type { Observation } from './knowledge.js';
import {
  coordinationRequestSchema, coordinationSchema, evidenceRequestSchema, evidenceSchema, memoryRequestSchema, memorySchema, projectStateSchema, searchRequestSchema,
  searchResultSchema, stateRequestSchema,
} from './reading.js';
import { findSecret } from './secrets.js';

// Used by the server and by the local program of the command-line tool, so an agent gets the same tools from both.
const tool = <I extends z.ZodObject, O extends z.ZodObject>(definition: { description: string; inputSchema: I; outputSchema: O }) => ({
  ...definition, annotations: { readOnlyHint: true },
});

export const readingTools = {
  get_project_state: tool({
    description:
      'What currently applies in the project of your session: blockers, disputed statements, constraints, decisions, and facts. Read ' +
      'it before you start to work. What was replaced is not in it; use search_memory for that.',
    inputSchema: stateRequestSchema, outputSchema: projectStateSchema,
  }),
  search_memory: tool({
    description:
      'Searches what the project knows or has known, including discoveries, replaced statements, and the other side of disputes. Use it to find out why ' +
      'something is as it is, or whether somebody ran into the same problem before.',
    inputSchema: searchRequestSchema, outputSchema: searchResultSchema,
  }),
  get_memory: tool({
    description: 'One entry with everything it has said before, and references to the evidence.', inputSchema: memoryRequestSchema, outputSchema: memorySchema,
  }),
  get_evidence: tool({
    description: 'One piece of evidence: who reported it, when, in which words, and where it comes from.', inputSchema: evidenceRequestSchema, outputSchema: evidenceSchema,
  }),
  get_coordination_context: tool({
    description:
      'What teammates work on right now, where their work overlaps with yours, requests and handed over tasks for the person you work for, and what became of their own. ' +
      'Read it again before a step that is hard to take back.',
    inputSchema: coordinationRequestSchema, outputSchema: coordinationSchema,
  }),
  get_handover: tool({
    description:
      'One task that was handed over, complete: what is done, where the code is, tests, decisions, the step that is left, and what it needs. Read it before you ' +
      'work on it, and again before a step that is hard to take back. Team Bus has checked none of it, so look yourself whether the branch, the commit, and the ticket are as it says.',
    inputSchema: handoverRequestSchema, outputSchema: fullHandoverSchema,
  }),
};

export const REPORT_DESCRIPTION =
  'Shares something you learned that could matter to other engineers, agents, or later sessions: unreleased breaking ' +
  'changes, temporary constraints, blockers, decisions, or wrong assumptions. Say where it comes from and how sure you ' +
  'are. Do not report secrets, private conversations, routine edits, or anything the repository already documents. If you use what ' +
  'Team Bus told you about a repository, name that repository in the scope, because not everyone may read about it. If start_session said ' +
  'sharedWithProductReaders, people outside engineering read your words, too: write what it means in plain words. Name branches in the scope, and files and commits in ' +
  'the references, not in the text. They do see links to outside sources.';

export const ASK_DESCRIPTION =
  'Asks one teammate to look at something: a question, a dependency, a decision, or a review that your work needs from them. It stays open until it is ' +
  'answered, declined, or withdrawn, and reaches them even if they are away now. Use it as soon as you notice it, and tell the user what you sent. It assigns ' +
  'no work. If the answer is selection_required, ask the user who it is for. What everybody should know belongs in report_knowledge.';

export const SETTLE_DESCRIPTION =
  'Settles a request: answers or declines one to the person you work for, or withdraws one of theirs. Only do this if the user has decided it or told you the ' +
  'answer. Having read a request does not settle it. An answer reaches only the other person; what everybody should know also belongs in report_knowledge.';

export const HAND_OVER_DESCRIPTION =
  'Passes a task on to one teammate, with what is done and the step that is left, so that they can go on without this conversation. Use it if the user wants ' +
  'somebody else to continue, or cannot do the next step. Look at git first: say local_only if anything is not pushed. Leave out what you do not know, or name ' +
  'it in unknown. It assigns nothing and gives no access: the other person decides. Tell the user what you sent. To correct it, call it again with replaces ' +
  'in a session of the same repository.';

export const SETTLE_HANDOVER_DESCRIPTION =
  'Accepts, declines, or finishes a task that was handed over to the person you work for, or withdraws one of theirs. Only do this if the user has decided it. ' +
  'Accepting does not make it done. Say done only when the step has really happened and you can say how one sees it. Each action needs the rights of the user, ' +
  'as if they had started it themselves.';

export const INTENT_DESCRIPTION =
  'Tells teammates what you are about to work on: the goal, the files or folders you expect to change, and the ticket. Call it before you change files, and again ' +
  'when the goal or the files change. The answer names teammates who work on the same files or the same ticket right now. It is a notice, not a lock: tell the ' +
  'user, and go on unless they say otherwise. It counts until end_intent or for 30 minutes after your last call to Team Bus. For small questions without changes, leave it out.';

export const INTENT_END_DESCRIPTION = 'Says that the work from report_intent is finished or given up, so that nobody is told about it any more.';

export const RATE_DESCRIPTION = 'Notes whether a notice about overlapping work helped. Only call it if the user has said so. Never judge it yourself, and do not ask for it.';

export const CHECK_DESCRIPTION =
  'Tells Team Bus that you have just looked again at a record in another system, such as a ticket, that something in Team Bus comes from. Look at it with ' +
  'your own tools first, and never change anything there. Statements from a record that has changed since are then marked as to be checked again. Send no ' +
  'text from the record. If it now says something else, or still says the same after a change, also call report_knowledge.';

/** Why a report may not be sent or stored at all. Checked on the developer's computer first, and always on the server. */
export function problemOf(observation: Pick<Observation, 'references'>): { code: ErrorCode; detail?: string } | undefined {
  const secret = findSecret(observation);
  if (secret) return { code: 'secret_found', detail: `It looks like ${secret}.` };
  const isRestricted = observation.references.some((reference) => reference.type === 'external' && reference.visibility === 'restricted');
  return isRestricted ? { code: 'source_restricted' } : undefined;
}
