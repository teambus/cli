import { z } from 'zod';
import { label, reportText, sourceReferenceSchema } from './knowledge.js';

const time = z.string();
const sessionId = z.uuid().describe('From start_session');

export const askSchema = z.object({
  eventId: z.uuid().describe('A new random UUID for each request. Use the same one again only to repeat the same request'),
  to: label(200).describe('The person it is for: the full name, or the ID from people. Take it from the user, the repository, or the ticket. Never guess who is responsible'),
  content: reportText.describe('What they have to look at, why it matters, and one concrete question. They do not know this conversation. No code dumps, transcripts, or secrets'),
  workItem: label(200).optional().describe('Ticket it is about, for example PAY-42'),
  /** No files: they could lie in a repository that the recipient may not read. */
  references: z.array(sourceReferenceSchema.options[0]).max(5).default([]).describe('Records in other systems where they can look it up'),
});
export type Ask = z.infer<typeof askSchema>;
export const askRequestSchema = z.object({ sessionId, request: askSchema });

export const personSchema = z.object({ id: z.uuid(), name: z.string() });
export const askResultSchema = z.object({
  status: z.enum(['sent', 'selection_required']),
  id: z.uuid().optional(),
  to: z.string().optional(),
  people: z.array(personSchema).optional().describe('Who can receive it. Nothing was sent yet'),
  next: z.string().optional(),
});
export type AskResult = z.infer<typeof askResultSchema>;

export const settlementSchema = z
  .object({
    outcome: z.enum(['answered', 'declined', 'withdrawn']).describe('answered or declined: a request to you. withdrawn: a request from you'),
    answer: reportText.optional().describe('Needed for answered. A few sentences that they can understand without this conversation'),
  })
  .refine((value) => value.outcome !== 'answered' || value.answer, { path: ['answer'], message: 'Say what the answer is' });
export type Settlement = z.infer<typeof settlementSchema>;
export const settleRequestSchema = z.object({ sessionId, id: z.uuid().describe('ID of the request'), settlement: settlementSchema });

const status = z.enum(['open', 'answered', 'declined', 'withdrawn']);
export const settleResultSchema = z.object({
  id: z.uuid(),
  accepted: z.boolean().describe('false: nothing was changed, because the request had been settled before in another way. Tell the user what status and answer say'),
  status,
  answer: z.string().optional().describe('The answer that counts'),
});
export type SettleResult = z.infer<typeof settleResultSchema>;

const requestSchema = z.object({
  id: z.uuid(),
  from: z.string(),
  to: z.string(),
  content: z.string(),
  workItem: z.string().optional(),
  references: z.array(z.looseObject({ system: z.string(), id: z.string(), url: z.string().optional() })).optional(),
  status: status.describe('Open until one of the two settles it. Reading it does not settle it'),
  createdAt: time,
  isOld: z.boolean().optional().describe('Open for more than two weeks. Ask whether it still matters'),
  deliveredAt: time.optional().describe('When an agent of the recipient fetched it. Whether the person read it is not known'),
  openedAt: time.optional().describe('When the recipient saw it on the website'),
  cannotReceive: z.boolean().optional().describe('The other person has no access any more. Your own request: withdraw it, or ask somebody else. One to you: an answer would reach nobody'),
  answer: z.string().optional(),
  settledAt: time.optional(),
});
export type TeamRequest = z.infer<typeof requestSchema>;

export const requestListSchema = z.object({
  notice: z.string(),
  toYou: z.array(requestSchema).describe('Open requests to the person you work for'),
  fromYou: z.array(requestSchema).describe('Their own requests: first what became of them, for a week after it was fetched, then the open ones'),
  nextCursor: z.string().optional().describe('There are more in one of the two lists'),
});
export type RequestList = z.infer<typeof requestListSchema>;
export const projectRequestsSchema = z.object({ projectId: z.uuid(), cursor: z.string().max(500).optional() });
