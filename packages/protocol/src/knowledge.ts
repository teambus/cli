import { z } from 'zod';

export const MAX_REPORT_LENGTH = 2_000;
export const MAX_REPORT_LINES = 30;

// Control characters, and characters that hide text or change its direction. Joiners stay: emoji and Persian need them.
const HIDDEN = String.raw`\p{Cs}\u202A-\u202E\u2066-\u2069\u{E0000}-\u{E007F}`;
const LINE = new RegExp(String.raw`^[^\p{Cc}\u2028\u2029${HIDDEN}]+$`, 'u');
export const TEXT = new RegExp(String.raw`^(?:[^\p{Cc}${HIDDEN}]|[\n\t\r])+$`, 'u');

/** One line of plain text, such as a name. */
export const label = (length: number) => z.string().trim().min(1).max(length).regex(LINE, 'Must be one line of plain text');
// PostgreSQL cannot store every year that a date can have.
const time = z.iso.datetime({ offset: true }).refine((value) => /^2[01]/.test(value), 'Must be between 2000 and 2199');
export const repositoryAddress = label(500).describe('Whole address of the repository, as in its git remote, for example github.com/acme/web. A short name is not found');

export const observationKindSchema = z
  .enum(['fact', 'decision', 'discovery', 'constraint', 'blocker', 'hypothesis', 'correction'])
  .describe('What it is. Use hypothesis for a guess, and correction if something reported before was wrong');
export const confidenceSchema = z
  .enum(['verified', 'reported', 'inferred'])
  .describe('verified: you checked it yourself. reported: somebody or a document said so. inferred: you concluded it');

export const lifecycleSchema = z.enum(['planned', 'in_development', 'implemented', 'tested', 'released', 'deprecated']);

const DIFF = /^(?:diff --git |--- \S.*\n\+\+\+ |@@ -\d+(?:,\d+)? \+\d+|index [0-9a-f]{7,}\.\.[0-9a-f]{7,})/m;
const TRANSCRIPT = /(?:^(?:user|human|assistant|system|ai)\s{0,3}:[\s\S]*?){3}/im;

export const reportText = z
  .string()
  .trim()
  .min(1)
  .max(MAX_REPORT_LENGTH)
  .refine((text) => text.split(/\r\n?|\n/).length <= MAX_REPORT_LINES, `Use at most ${MAX_REPORT_LINES} lines`)
  .refine((text) => TEXT.test(text), 'Must be plain text')
  .refine((text) => !DIFF.test(text) && !TRANSCRIPT.test(text), 'Describe it in your own words, without diffs or transcripts')
  .describe('What another engineer or agent should know, in a few sentences. No code dumps, transcripts, or secrets');

export const sourceReferenceSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('external'),
    system: z.string().regex(/^[a-z0-9-]{1,50}$/).describe('For example linear, jira, or github'),
    id: label(200).describe('For example PAY-42'),
    url: z.url({ protocol: /^https$/ }).max(1_000).optional(),
    asOf: time.describe('When you read it there'),
    changedAt: time.optional().describe('When the record itself was last changed, as its system shows it, for example updatedAt. Name it if you can: it shows later whether this is out of date. Leave it out if you did not read the record'),
    visibility: z
      .enum(['project', 'restricted', 'unknown'])
      .describe('project: everyone in this project may see the source. restricted: not everyone may. unknown: you cannot tell'),
  }),
  z.object({ type: z.literal('file'), repository: repositoryAddress, path: label(500), revision: label(200).optional() }),
  z.object({ type: z.literal('statement') }).describe('Somebody said so, for example the user'),
]);

const external = sourceReferenceSchema.options[0].shape;
/** What an agent found when it looked at an outside record again. No text on purpose: what it says now belongs in a report. */
export const sourceCheckSchema = z
  .object({
    system: external.system.describe('As in the source that you look at again, for example linear'),
    id: external.id.describe('As in the source, for example PAY-42'),
    outcome: z.enum(['read', 'not_available']).describe('not_available: your tool works, but the record was not found or you may not open it. If the tool itself fails, do not call this'),
    changedAt: external.changedAt.describe('Needed for read. When the record itself was last changed, as its system shows it, for example updatedAt. Not when you read it'),
    visibility: external.visibility.optional().describe('Needed for read. project: everyone in this project may see the record. restricted: not everyone may. unknown: you cannot tell'),
  })
  .refine((check) => check.outcome !== 'read' || (check.changedAt && check.visibility), { path: ['changedAt'], message: 'For read, name changedAt and visibility' });
export type SourceCheck = z.infer<typeof sourceCheckSchema>;
export const sourceCheckRequestSchema = z.object({ sessionId: z.uuid().describe('From start_session'), check: sourceCheckSchema });
/** Never says whether anything is known from this record. */
export const sourceCheckResultSchema = z.object({ status: z.literal('queued') });
export type SourceCheckResult = z.infer<typeof sourceCheckResultSchema>;

export const observationSchema = z.object({
  eventId: z.uuid().describe('A new random UUID for each report. Use the same one again only to repeat the same report'),
  content: reportText,
  kind: observationKindSchema,
  confidence: confidenceSchema,
  scope: z
    .object({
      repositories: z.array(repositoryAddress).max(20).default([]),
      services: z.array(label(100)).max(20).default([]),
      branches: z.array(label(200)).max(20).default([]),
      environments: z.array(label(50)).max(10).default([]).describe('For example production'),
    })
    .prefault({})
    .describe('What it is about. The repository of the session is always included'),
  references: z.array(sourceReferenceSchema).max(10).default([]).describe('Where it comes from'),
  feature: label(100).optional().describe('Name of the product feature it is about, as product people call it, for example Checkout v2'),
  lifecycle: lifecycleSchema
    .optional()
    .describe('Stage of the feature, only if you know it. implemented: built, for example merged. Needs a feature. released: people can use it, and needs an environment in the scope. Never conclude released from finished work or passed tests'),
  supersedes: z.array(z.uuid()).max(20).default([]).describe('IDs of entries that this makes outdated'),
  observedAt: time.optional(),
  validUntil: time.optional().describe('When it should be checked again'),
})
  .refine((report) => !report.lifecycle || report.feature, { path: ['feature'], message: 'Name the feature that has this lifecycle' })
  // Released somewhere is easily read as released to customers.
  .refine((report) => report.lifecycle !== 'released' || report.scope.environments.length > 0, { path: ['scope', 'environments'], message: 'Name the environments it is released to' });
export type Observation = z.infer<typeof observationSchema>;

export const reportSchema = z.object({ sessionId: z.uuid().describe('From start_session'), observation: observationSchema });

/** How well a report is supported. `confirmed` is missing on purpose: when it arrives, nothing has been checked. */
export const evidenceOf = ({ kind, confidence }: Pick<Observation, 'kind' | 'confidence'>) =>
  confidence === 'inferred' || kind === 'hypothesis' ? ('inferred' as const) : ('reported' as const);

export const reportResultSchema = z.object({
  id: z.uuid(),
  status: z.enum(['queued', 'curated', 'rejected']),
  evidence: z.enum(['reported', 'inferred']),
});
export type ReportResult = z.infer<typeof reportResultSchema>;

export const sessionStartSchema = z.object({
  projectId: z.uuid().optional().describe('Needed if the repository does not belong to exactly one of your projects'),
  // Never optional: leaving it out would open reports about a restricted repository to the whole project.
  repository: repositoryAddress
    .nullable()
    .describe('Git remote of the repository you work in. null only if you work in none: your reports are then open to the whole project'),
  branch: label(200).optional(),
  client: label(100).describe('Your name and version, for example claude-code 2.1'),
  workItem: label(200).optional().describe('The task you work on, for example PAY-42'),
  capabilities: z.array(z.string().regex(/^[a-z0-9-]{1,50}$/)).max(20).default([]).describe('What your client supports, for example hooks'),
});
export type SessionStart = z.infer<typeof sessionStartSchema>;
/** `own` leaves out what an admin only manages. With a repository, it is always so. */
export const projectsRequestSchema = z.object({ repository: repositoryAddress.optional(), own: z.literal('true').optional() });
export const sessionHeartbeatSchema = z.object({ branch: label(200).optional() });

const named = z.object({ id: z.uuid(), name: z.string() });
export const sessionResultSchema = z.object({
  status: z.enum(['started', 'selection_required']),
  sessionId: z.uuid().optional(),
  project: named.optional(),
  sharedWithProductReaders: z
    .boolean()
    .optional()
    .describe('true: people outside engineering can read your reports as you write them, unless a restricted repository is involved. Leave out what is internal'),
  /** Only if a choice is needed. */
  projects: z.array(named).optional(),
  next: z.string().optional().describe('What to do now'),
});
export type SessionResult = z.infer<typeof sessionResultSchema>;

/** `https://host/path`, or `user@host:path`. A single letter before the colon is a drive on Windows. */
export const isNetworkAddress = (remote: string) => /^(https?|ssh|git):\/\/[^/]/i.test(remote) || /^[^/\\:]{2,}:(?!\/\/|:)/.test(remote);

/** One way to write the address of a repository, out of the many that git accepts. */
export function repositoryName(address: string): string {
  return address
    .trim()
    .toLowerCase()
    // `ssh://host:22/path` has a port, but in `git@host:22/path` the path starts after the colon.
    .replace(/^[a-z][a-z0-9+.-]*:\/\/(?:[^/@]*@)?([^/:]+)(?::\d+)?/, '$1')
    .replace(/^[^/@]*@/, '')
    .replace(/^([^/:]+):/, '$1/')
    .replace(/[?#].*$/, '')
    .replace(/\/+$/, '')
    .replace(/\.git$/, '')
    .replace(/\/{2,}/g, '/');
}
