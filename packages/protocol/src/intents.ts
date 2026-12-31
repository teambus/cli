import { z } from 'zod';
import { label } from './knowledge.js';

const sessionId = z.uuid().describe('From start_session');

/** `src\pay\` and `./src/pay` are the same place as `src/pay`. */
const tidy = (path: string) => path.trim().replaceAll('\\', '/').replace(/\/{2,}/g, '/').replace(/^(?:\.\/)+/, '').replace(/\/$/, '');
/** An address is not a file, and tidying it would hide a password in it from the search for secrets. */
const isInside = (path: string) => path !== '' && !/^(?:\/|[a-z][\w+.-]*:)|:\//i.test(path) && !path.split('/').some((part) => part === '.' || part === '..');
const pathSchema = label(500)
  .transform(tidy)
  .refine(isInside, 'Must be a file or folder inside the repository, written from its root, for example src/pay')
  .refine((path) => !/[*?]/.test(path), 'Must be a file or folder. Wildcards do not work here');

export const intentSchema = z.object({
  goal: label(300).describe('What you want to achieve, in one short sentence that a teammate understands. No secrets'),
  paths: z.array(pathSchema).max(20).default([]).describe('Files or folders that you expect to change, from the root of the repository, for example src/pay/checkout.ts. As exact as you can: a whole source folder would cause useless notices'),
  workItem: label(200).optional().describe('Ticket, for example PAY-42. If you leave it out, the one from start_session counts'),
});
export type Intent = z.infer<typeof intentSchema>;
/** Without an intent, the work is finished. */
export const intentRequestSchema = z.object({ sessionId, intent: intentSchema });
export const intentEndSchema = z.object({ sessionId });

const comparable = (text: string) => text.normalize('NFKC').toLowerCase();
/** Upper and lower case count as the same, because on Windows and macOS they are the same file. */
export function overlaps(one: string, other: string): boolean {
  const [a, b] = [`${comparable(one)}/`, `${comparable(other)}/`];
  return a.startsWith(b) || b.startsWith(a);
}
export const isSameTicket = (one: string | null | undefined, other: string | null | undefined) => Boolean(one && other && comparable(one).trim() === comparable(other).trim());

const work = {
  who: z.string(),
  goal: z.string(),
  workItem: z.string().optional(),
  repository: z.string().optional(),
};
export const activeWorkSchema = z.object({ ...work, paths: z.array(z.string()).optional(), more: z.boolean().optional().describe('More paths than are shown') });
export type ActiveWork = z.infer<typeof activeWorkSchema>;
export const overlapSchema = z.object({
  id: z.uuid().describe('Of this notice, for rate_overlap'),
  ...work,
  sameTicket: z.string().optional(),
  samePaths: z.array(z.object({ yours: z.string(), theirs: z.string() })).optional(),
  more: z.boolean().optional().describe('More paths overlap than are shown'),
});
export type Overlap = z.infer<typeof overlapSchema>;

/** Of a whole list. */
export const leftOut = z.boolean().optional().describe('There is more than is shown here');
export const intentResultSchema = z.object({
  status: z.enum(['noted', 'ended']),
  overlaps: z.array(overlapSchema).describe('Teammates who work on the same files or the same ticket right now. Tell the user before you change anything there'),
  notice: z.string().optional(),
  leftOut,
  next: z.string().optional(),
});
export type IntentResult = z.infer<typeof intentResultSchema>;
export const overlapListSchema = z.object({ notice: z.string(), overlaps: z.array(overlapSchema), leftOut });
export type OverlapList = z.infer<typeof overlapListSchema>;

export const ratingSchema = z.object({ useful: z.boolean() });
export const ratingRequestSchema = z.object({ id: z.uuid().describe('ID of the notice'), useful: ratingSchema.shape.useful });
export const ratingResultSchema = z.object({ status: z.literal('noted') });
