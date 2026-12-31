import { z } from 'zod';

export const errorCodes = [
  'invalid_request', 'unauthorized', 'forbidden', 'not_found', 'conflict', 'rate_limited', 'internal', 'unavailable', 'tool_outdated',
  // For a report. The agent can correct these itself.
  'secret_found', 'source_restricted', 'report_id_used', 'repository_unavailable', 'too_many_open',
  // From the sign-in service.
  'invalid_email', 'weak_password', 'invalid_token', 'invalid_credentials', 'email_taken',
  'sign_up_closed',
] as const;

/** The body of every failed request. A resource the caller may not see is `not_found`, like a missing one. */
export const errorBodySchema = z.object({
  error: z.object({
    code: z.enum(errorCodes),
    message: z.string(),
    requestId: z.string(),
  }),
});
export type ErrorBody = z.infer<typeof errorBodySchema>;
export type ErrorCode = ErrorBody['error']['code'];

/** What callers read. An agent may act on it, so it says what to do. */
export const errorMessages: Record<ErrorCode, string> = {
  invalid_request: 'The request is not valid.',
  secret_found: 'The text seems to contain a secret. Leave it out and try again.',
  source_restricted: 'Not everyone in the project may see this source, so it cannot be shared here.',
  repository_unavailable:
    'This repository is not available to you in Team Bus. Do not start without it, and do not report what you learned in it. ' +
    'Tell the user that an admin has to add it to the project or give access.',
  report_id_used: 'This event ID was already used for a different report. Send the report again with a new random UUID.',
  too_many_open: 'This person already has too many open requests or handovers from you. Tell the user, who can withdraw some.',
  invalid_email: 'The email address is not valid.',
  weak_password: 'The password is too short or too long.',
  invalid_token: 'The link is not valid any more.',
  unauthorized: 'Not signed in, or the token is not valid here.',
  invalid_credentials: 'The email address or password is wrong.',
  forbidden: 'This is not allowed.',
  not_found: 'Not found.',
  conflict: 'This conflicts with the current state.',
  email_taken: 'An account with this email address exists already.',
  sign_up_closed: 'You need an invitation to create an account, and this one is missing, has expired, or was made for another address.',
  rate_limited: 'Too many requests. Try again later.',
  internal: 'Something went wrong.',
  unavailable: 'This is not available right now. Try again later.',
  tool_outdated: 'This version of teambus is too old for the server. To update it, run: teambus update',
};

export const REQUEST_ID_HEADER = 'x-request-id';

/** Only short, plain IDs are accepted from callers, because they end up in logs. */
export const requestIdSchema = z.string().regex(/^[A-Za-z0-9-]{8,64}$/);
