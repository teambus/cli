import { errorBodySchema, TOOL_VERSION, TOOL_VERSION_HEADER, type ErrorCode } from '@teambus/protocol/agent';
import type { z } from 'zod';

/** Team Bus answered, and refused. */
export class Refused extends Error {
  constructor(readonly code: ErrorCode, message: string, readonly retryAfter: number | undefined) {
    super(message);
  }
}
/** There was no usable answer. */
export class Unreachable extends Error {
  override name = 'Unreachable';
}
/** Team Bus is there, but failed at this one request. Others may work. */
export class Failed extends Unreachable {
  override name = 'Failed';
}

const TIMEOUT_MS = 10_000;

/** An address such as `https://bus.example.com`. The token goes there, so unencrypted only on this computer. */
export function serverAddress(text: string): string | undefined {
  if (!URL.canParse(text)) return undefined;
  const { protocol, hostname, origin, username, password, pathname, search, hash } = new URL(text);
  const isLocal = ['localhost', '127.0.0.1', '[::1]'].includes(hostname);
  return (protocol === 'https:' || (protocol === 'http:' && isLocal)) && !username && !password && pathname === '/' && !search && !hash ? origin : undefined;
}

export type Client = <T extends z.ZodType>(method: string, path: string, schema: T, options?: { body?: unknown; token?: string | undefined }) => Promise<z.output<T>>;

export const clientFor = (server: string, fetcher: typeof fetch): Client => async (method, path, schema, { body, token } = {}) => {
  let response: Response;
  let text: string;
  try {
    response = await fetcher(`${server}/api/v1${path}`, {
      method,
      headers: { [TOOL_VERSION_HEADER]: TOOL_VERSION, ...(token && { authorization: `Bearer ${token}` }), ...(body !== undefined && { 'content-type': 'application/json' }) },
      ...(body !== undefined && { body: JSON.stringify(body) }),
      // Nobody else may get the token, wherever the server points to.
      redirect: 'manual',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    text = await response.text();
  } catch (error) {
    throw new Unreachable('Team Bus cannot be reached.', { cause: error });
  }
  if (response.status >= 300 && response.status < 400) throw new Unreachable('This address points somewhere else. Check the server address.');
  let content: unknown;
  try {
    content = text ? JSON.parse(text) : undefined;
  } catch {
    throw new Unreachable('The answer did not come from Team Bus.');
  }
  if (!response.ok) {
    const problem = errorBodySchema.safeParse(content);
    if (problem.success && problem.data.error.code === 'internal') throw new Failed('Team Bus had an internal problem with this.');
    if (!problem.success || response.status >= 500) throw new Unreachable('Team Bus cannot answer right now.');
    throw new Refused(problem.data.error.code, problem.data.error.message, Number(response.headers.get('retry-after')) || undefined);
  }
  const result = schema.safeParse(content);
  if (!result.success) throw new Failed('Team Bus gave an unexpected answer. This program may be too old. To update it: teambus update');
  return result.data;
};
