import { z } from 'zod';
import { label, reportText, sourceReferenceSchema } from './knowledge.js';
import { personSchema } from './requests.js';

const time = z.string();
const sessionId = z.uuid().describe('From start_session');
const MOST_LETTERS = 8_000;
const list = (length: number, most: number) => z.array(label(length)).max(most);

export const packetSchema = z
  .object({
    goal: label(300).describe('What the whole task is for'),
    done: list(300, 12).min(1).describe('What is finished. Only what you know, not what was planned'),
    code: z
      .object({
        state: z.enum(['pushed', 'local_only', 'none']).describe('pushed: all of it can be fetched. local_only: some of it exists only on this computer. none: there is no code'),
        branch: label(200).optional(),
        commit: z.string().trim().regex(/^[0-9a-f]{7,64}$/i, 'Must be the ID of a commit').optional(),
        pullRequest: label(300).optional().describe('Its address or number'),
      })
      .refine((code) => code.state !== 'pushed' || code.branch || code.commit, { path: ['branch'], message: 'Name the branch or the commit that was pushed' })
      .describe('Look at git before you fill this in'),
    tests: list(300, 10).optional().describe('What was tested, with the result, and what was not'),
    decisions: list(400, 10).optional().describe('What was decided and why'),
    next: label(500).describe('The step that is left for the other person'),
    needs: list(300, 10).optional().describe('What that step needs: access, an approval, an order, a time. Never a password or key'),
    unknown: list(300, 10).optional().describe('What you do not know or could not check'),
    workItem: label(200).optional().describe('Ticket it is about, for example PAY-42'),
    /** No files, as for requests. */
    references: z.array(sourceReferenceSchema.options[0]).max(5).default([]).describe('Records in other systems where they can look it up'),
  })
  .refine((packet) => JSON.stringify(packet).length <= MOST_LETTERS, 'It is too long. Keep to what the next step needs');
export type Packet = z.infer<typeof packetSchema>;

const seen = { id: z.uuid(), version: z.number().int().min(1).max(100_000) };
export const handOverSchema = z
  .object({
    eventId: z.uuid().describe('A new random UUID for each call. Use the same one again only to repeat the same call'),
    to: label(200).optional().describe('The person it goes to: the full name, or the ID from people. Take it from the user. Never guess'),
    replaces: z.object(seen).optional().describe('Instead of to: the ID and the version of your handover that this corrects'),
    packet: packetSchema,
  })
  .refine((value) => (value.to === undefined) !== (value.replaces === undefined), { path: ['to'], message: 'Give either to or replaces' });
export type HandOver = z.infer<typeof handOverSchema>;
export const handOverRequestSchema = z.object({ sessionId, handover: handOverSchema });

export const handOverResultSchema = z.object({
  status: z.enum(['sent', 'updated', 'selection_required', 'not_changed']),
  id: z.uuid().optional(),
  version: z.number().optional().describe('The version that counts now'),
  to: z.string().optional(),
  people: z.array(personSchema).optional().describe('Who can receive it. Nothing was sent yet'),
  next: z.string().optional(),
});
export type HandOverResult = z.infer<typeof handOverResultSchema>;

export const handoverSettlementSchema = z
  .object({
    version: seen.version.describe('The version that the user has decided about'),
    outcome: z.enum(['accepted', 'declined', 'done', 'withdrawn']).describe('accepted, declined, or done: one to the user. withdrawn: one from the user'),
    note: reportText.optional().describe('Needed for done: how one can see that it is done, for example the output of a command or a link. For declined, the reason'),
  })
  .refine((value) => value.outcome !== 'done' || value.note, { path: ['note'], message: 'Say how one can see that it is done' })
  .refine((value) => value.outcome !== 'accepted' || !value.note, { path: ['note'], message: 'Accepting has no note' });
export type HandoverSettlement = z.infer<typeof handoverSettlementSchema>;
export const settleHandoverRequestSchema = z.object({ sessionId, id: z.uuid().describe('ID of the handover'), settlement: handoverSettlementSchema });

const status = z.enum(['open', 'accepted', 'declined', 'done', 'withdrawn']);
export const handoverResultSchema = z.object({
  id: z.uuid(),
  changed: z.boolean().describe('false: nothing was changed. Tell the user why; next says it'),
  status,
  version: z.number(),
  note: z.string().optional(),
  next: z.string().optional(),
});
export type HandoverResult = z.infer<typeof handoverResultSchema>;

const handoverSchema = z.object({
  id: z.uuid(),
  version: z.number(),
  from: z.string(),
  to: z.string(),
  status: status.describe('Reading or accepting it does not make it done'),
  goal: z.string(),
  next: z.string().describe('The step that is left'),
  code: z.enum(['pushed', 'local_only', 'none']),
  workItem: z.string().optional(),
  createdAt: time,
  updatedAt: time,
  isOld: z.boolean().optional().describe('Not changed for more than two weeks, and not done. The code may have moved on'),
  acceptedVersion: z.number().optional(),
  changedParts: z.array(z.string()).optional().describe('What is different from the version that was accepted'),
  deliveredAt: time.optional().describe('When an agent of the recipient fetched this version. Whether the person read it is not known'),
  openedAt: time.optional().describe('When the recipient saw this version on the website'),
  cannotReceive: z.boolean().optional().describe('The other person has no access any more'),
  note: z.string().optional().describe('For done, what the recipient names as evidence. Team Bus has not checked it'),
  settledAt: time.optional(),
});
export type Handover = z.infer<typeof handoverSchema>;

export const handoverListSchema = z.object({
  notice: z.string(),
  toYou: z.array(handoverSchema).describe('Handed over to the person you work for, and not done. withdrawn: they had accepted it, so tell them to stop'),
  fromYou: z.array(handoverSchema).describe('What they handed over: not done yet, or settled, for a week after that was fetched'),
  nextCursor: z.string().optional().describe('There are more in one of the two lists'),
});
export type HandoverList = z.infer<typeof handoverListSchema>;

export const handoverRequestSchema = z.object({ sessionId, id: z.uuid().describe('ID of the handover') });
export const fullHandoverSchema = handoverSchema.extend({
  notice: z.string(),
  attention: z.array(z.string()).describe('Check this before you go on'),
  /** Not checked again: a newer server may allow more. */
  packet: z.looseObject({
    goal: z.string(), done: z.array(z.string()), next: z.string(),
    code: z.looseObject({ state: z.string(), branch: z.string().optional(), commit: z.string().optional(), pullRequest: z.string().optional() }),
    tests: z.array(z.string()).optional(), decisions: z.array(z.string()).optional(), needs: z.array(z.string()).optional(), unknown: z.array(z.string()).optional(),
    workItem: z.string().optional(), references: z.array(z.looseObject({ system: z.string(), id: z.string(), url: z.string().optional() })).optional(),
  }),
});
export type FullHandover = z.infer<typeof fullHandoverSchema>;
