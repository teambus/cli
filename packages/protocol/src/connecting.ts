import { z } from 'zod';
import { toolVersionSchema } from './versions.js';

export const audienceSchema = z.enum(['engineering', 'product']);

export const named = z.object({ id: z.uuid(), name: z.string() });
export const projectListSchema = z.object({ projects: z.array(named) });
export type Project = z.infer<typeof named>;

// What a device gets back. It checks the answers, because it may be older or newer than the server.
export const pairingStartedSchema = z.object({
  deviceCode: z.string(), code: z.string(), approveAt: z.string(), expiresIn: z.number().min(1).max(3_600), interval: z.number().min(1).max(60),
});
export type PairingStarted = z.infer<typeof pairingStartedSchema>;
export const pairingResultSchema = z.discriminatedUnion('status', [
  z.object({ status: z.literal('approved'), token: z.string().min(1) }),
  z.object({ status: z.enum(['authorization_pending', 'slow_down', 'access_denied', 'expired_token']) }),
]);

/** What a token belongs to. */
export const agentSchema = z.object({ name: z.string(), member: z.string(), memberId: z.uuid(), workspace: named, audience: audienceSchema, expiresAt: z.iso.datetime(), tool: z.object({ newest: toolVersionSchema }).optional() });
export type Agent = z.infer<typeof agentSchema>;
