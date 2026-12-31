import { z } from 'zod';
import { handoverListSchema } from './handovers.js';
import { activeWorkSchema, leftOut, overlapSchema } from './intents.js';
import { observationKindSchema, repositoryAddress, TEXT } from './knowledge.js';
import { requestListSchema } from './requests.js';

const sessionId = z.uuid().describe('From start_session. Everything is read from the project of that session');
const cursor = z.string().max(500).optional().describe('nextCursor of the page before');
const inRepository = repositoryAddress.optional().describe('Only what involves this repository, or no repository at all');
const time = z.string();

export const stateRequestSchema = z.object({ sessionId, repository: inRepository, cursor });
/** Without a session, for the start of an agent. */
export const projectStateRequestSchema = stateRequestSchema.omit({ sessionId: true }).extend({ projectId: z.uuid() });
export const searchRequestSchema = z.object({
  sessionId,
  query: z.string().trim().min(1).max(500).regex(TEXT, 'Must be plain text').describe('Words to look for. Entries with more of them come first'),
  repository: inRepository,
  cursor,
});
export const memoryRequestSchema = z.object({ sessionId, id: z.uuid().describe('ID of an entry, from the state or a search') });
export const evidenceRequestSchema = z.object({ sessionId, ref: z.uuid().describe('ref of a piece of evidence, from get_memory') });
export const coordinationRequestSchema = z.object({ sessionId, cursor });

const entryStatus = z
  .enum(['active', 'disputed', 'stale', 'superseded', 'retracted', 'archived', 'pending_review'])
  .describe('active: applies. disputed: others said the opposite. stale: has to be checked again. pending_review: nobody compared it with the rest yet. The others no longer apply');
const evidenceLevel = z.enum(['reported', 'inferred']).describe('Team Bus has not checked either. inferred is a guess');
const sourceStatus = z.enum(['unchecked', 'current', 'stale', 'changed', 'unreachable']).describe('Team Bus never looks itself. unchecked: nobody looked again since it was reported, or the report does not say what was read. current: unchanged when an agent looked at checkedAt, which does not prove the statement. stale: too long ago. changed: changed since, so look again. unreachable: somebody could not open it');
const externalSource = z.object({ system: z.string(), id: z.string(), url: z.string().optional(), status: sourceStatus });
const notice = z.string();

const entry = z.object({
  id: z.uuid(),
  kind: observationKindSchema,
  content: z.string(),
  status: entryStatus,
  evidence: evidenceLevel,
  confirmedAt: time.describe('When somebody last said so'),
  expiresAt: time.optional(),
  /** Missing means all. */
  environments: z.array(z.string()).optional(),
  repositories: z.array(z.string()).optional(),
});

const replacedBy = z.uuid().optional().describe('The entry that took its place. That one can have been replaced as well');

export const projectStateSchema = z.object({
  notice,
  project: z.object({ id: z.uuid(), name: z.string() }),
  version: z.string().describe('Changes whenever an entry that you may see, or its evidence, changes'),
  entries: z.array(entry.extend({
    contradictedBy: z.array(z.object({ content: z.string(), statedAt: time, isRetraction: z.boolean().optional().describe('A person retracted the entry for this reason, and it was reported again since') })).optional().describe('Long ones are cut'),
    sources: z.array(externalSource).optional().describe('What speaks for it. What speaks against it is in get_memory'),
    moreEvidence: z.boolean().optional().describe('There are more contradictions or sources than shown, see get_memory'),
  })),
  // Optional, because the command-line tool can be newer than the server.
  counts: z.object({ active: z.number().int(), disputed: z.number().int(), stale: z.number().int(), pending_review: z.number().int() }).optional().describe('How many entries there are of each status, on all pages together'),
  nextCursor: z.string().optional().describe('There is more. What matters most came first. If the next page has another version, something changed: start again, or you may miss it'),
});
export type ProjectState = z.infer<typeof projectStateSchema>;

export const searchResultSchema = z.object({
  notice,
  results: z.array(entry.extend({
    kind: observationKindSchema.optional().describe('Missing for an earlier text of an entry'),
    version: z.number().int(),
    replacedBy,
    sourceStatus: z.enum(['changed', 'unreachable']).optional().describe('An outside source of this entry changed since, or somebody could not open it. get_memory names it'),
    foundIn: z
      .object({ ref: z.uuid(), stance: z.enum(['supports', 'contradicts']), content: z.string(), statedAt: time.optional() })
      .optional()
      .describe('The words were found in this report about the entry, not in the entry. contradicts: it says something else than the entry. Long ones are cut'),
  })),
  nextCursor: z.string().optional(),
});
export type SearchResult = z.infer<typeof searchResultSchema>;

export const memorySchema = z.object({
  notice,
  entry: entry.extend({ replacedBy }),
  history: z
    .array(z.object({
      version: z.number().int(),
      content: z.string(),
      status: entryStatus,
      evidenceLevel,
      environments: z.array(z.string()).optional(),
      since: time,
      evidence: z.array(z.object({ ref: z.uuid(), stance: z.enum(['supports', 'contradicts']), statedAt: time.optional() })),
      moreEvidence: z.boolean().optional().describe('Different statements are shown first, then repeated ones, then external sources'),
    }))
    .describe('What the entry has said, the latest first'),
  olderLeftOut: z.boolean().optional(),
});
export type Memory = z.infer<typeof memorySchema>;

export const evidenceSchema = z.object({
  notice,
  ref: z.uuid(),
  entryId: z.uuid(),
  stance: z.enum(['supports', 'contradicts']),
  report: z
    .object({
      content: z.string(),
      kind: observationKindSchema,
      claimed: z.enum(['verified', 'reported', 'inferred']).describe('What the reporter said about it. verified is a claim, too'),
      reportedBy: z.string(),
      decided: z.enum(['correct', 'confirm', 'retract']).optional().describe('A person decided this about the entry on the website. For retract, the content is the reason'),
      statedAt: time,
      receivedAt: time,
      environments: z.array(z.string()).optional(),
      repositories: z.array(z.string()).optional(),
      branches: z.array(z.string()).optional(),
      sources: z.array(z.record(z.string(), z.unknown())).optional(),
    })
    .optional(),
  external: externalSource.extend({ asOf: time.optional(), checkedAt: time.optional() }).optional(),
});
/** The same for people, who have no session. */
export const projectSearchRequestSchema = searchRequestSchema.omit({ sessionId: true }).extend({ projectId: z.uuid() });
export type Evidence = z.infer<typeof evidenceSchema>;

export const coordinationSchema = z.object({
  activeWork: z.array(activeWorkSchema).describe('What agents of teammates have said they work on right now. Most of it does not concern you'),
  notifications: z.array(overlapSchema).describe('Teammates whose work overlaps with what the person you work for has going on: the same files or the same ticket'),
  notice: z.string().optional(),
  leftOut,
  requests: requestListSchema.optional().describe('Missing if the server does not know requests yet'),
  handovers: handoverListSchema.optional().describe('Tasks that teammates passed on. Missing if the server does not know them yet'),
});
export type Coordination = z.infer<typeof coordinationSchema>;
