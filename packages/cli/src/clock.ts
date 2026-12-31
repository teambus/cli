import type { Tools } from './commands.js';

/** The same tools, but they notice how far the clock of the server is ahead of this computer. Undefined before the first answer. */
export function comparingClocks(tools: Tools): { tools: Tools; ahead: () => number | undefined } {
  let ahead: number | undefined;
  return {
    ahead: () => ahead,
    tools: {
      ...tools,
      fetch: async (input, init) => {
        const response = await tools.fetch(input, init);
        const date = Date.parse(response.headers.get('date') ?? '');
        if (date) ahead = date - tools.now();
        return response;
      },
    },
  };
}
