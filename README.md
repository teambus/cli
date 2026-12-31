# TeamBus: command-line tool and plugin for Claude Code

This is the code that runs on your computer when you use [TeamBus](https://teambus.dev), so that you can check what it does before you install it.

| Folder | What | On npm |
|---|---|---|
| [`packages/cli`](packages/cli) | The command `teambus`, which connects a computer and its coding agents | `@teambus/cli` |
| [`packages/adapters/claude-code`](packages/adapters/claude-code) | The plugin for Claude Code | `@teambus/claude-code-plugin` |
| [`packages/protocol`](packages/protocol) | The messages between the tool and the server | part of `@teambus/cli` |

How to install and use the first two is in the README of their folders.

## Where to look first

- What is sent, and when: [`bridge.ts`](packages/cli/src/bridge.ts) for the agent, [`context.ts`](packages/cli/src/context.ts) for the hooks of Claude Code, [`commands.ts`](packages/cli/src/commands.ts) for what you type, all through [`client.ts`](packages/cli/src/client.ts). Updates come from npm: [`npm.ts`](packages/cli/src/npm.ts)
- Nothing is reported without your agreement: [`consent.ts`](packages/cli/src/consent.ts) asks, and [`rules.ts`](packages/cli/src/rules.ts) holds back the rest
- Where the access token is kept: [`secrets.ts`](packages/cli/src/secrets.ts)
- What the agent is told: [`mcp.ts`](packages/cli/src/mcp.ts), the descriptions in [`packages/protocol/src`](packages/protocol/src), the text about the project in [`block.ts`](packages/cli/src/block.ts), and the [skill](packages/adapters/claude-code/skills/team-awareness/SKILL.md)

## Build it yourself

You need Node.js 22.13 or newer and pnpm.

```bash
pnpm install
pnpm typecheck
pnpm test
pnpm pack:cli FOLDER   # the package as npm gets it, into a new folder
```

## Questions, bugs, and changes

Open an issue here. The server is developed in another repository, and this one is a copy of a part of it. That is why we do not merge pull requests here, but we read them and bring good changes over.

**Security problems:** please write to [hello@teambus.dev](mailto:hello@teambus.dev) instead of opening an issue.

## License

[MIT](LICENSE), for this repository. The TeamBus service is not part of it.
