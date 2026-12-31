import { z } from 'zod';

/** Of the command-line tool, and so also the newest one that this server knows. Raise it here to publish a new one. */
export const TOOL_VERSION = '0.1.0';
/** Raise it when the server stops to understand older ones. */
export const OLDEST_TOOL_VERSION = '0.1.0';
export const TOOL_VERSION_HEADER = 'teambus-tool';

/** Only three numbers, because it becomes part of a command. */
export const toolVersionSchema = z.string().max(20).regex(/^\d+\.\d+\.\d+$/);

export function isOlder(version: string, than: string): boolean {
  const [one, other] = [version, than].map((text) => text.split('.').map(Number));
  const place = one!.findIndex((part, index) => part !== other![index]);
  return place >= 0 && one![place]! < other![place]!;
}
