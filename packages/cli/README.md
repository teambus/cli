# teambus

Connects your computer and your coding agents to [TeamBus](https://teambus.dev), so that they know what your teammates and their agents have learned.

```bash
npm install -g @teambus/cli
teambus pair        # connect this computer: you approve it in the browser
teambus use         # in a repository: use TeamBus there
teambus help        # everything else
```

It needs Node.js 22.13 or newer. On Linux, it keeps its access token in the keyring of the system, such as GNOME Keyring.

**With Claude Code,** install the plugin as well. It shows your agent the state of the project at the start and when it changes, and tells it when to report:

```bash
claude plugin marketplace add https://teambus.dev/claude-code.json
claude plugin install team-bus@teambus
```

**With another agent** that speaks MCP, let it start `teambus mcp` in the folder of the repository.

## Updates

- `teambus update` installs the newest version. Restart agents that are running: until then, a part of them uses the version before.
- `teambus update 0.1.0` installs a certain one, for example to go back.
- `teambus update --auto on` lets it happen by itself. The new version is used once no agent on this computer runs. It is off until you turn it on.

Updates come from the npm registry that your npm uses, and are kept in the settings folder of Team Bus. A version that does not start on your computer is not used. `npm install -g @teambus/cli` works, too.

## What is sent

Nothing about a repository, before you run `teambus use` in it. Then agents can read what applies there: for that, the server gets the address of the repository, the branch, the name of the task, and search words.
Agents report only after `teambus reporting on`, which explains what is shared and asks you. The [documentation](https://teambus.dev/docs/security) has the details.

## Source code

[github.com/teambus/cli](https://github.com/teambus/cli). Questions and bugs are welcome there.

## License

[MIT](LICENSE)
