# Team Bus for Claude Code

At the start of a session, your agent sees what currently applies in the project. If you agree, it also reports what it learns.

## Install

1. Install the `teambus` command: `npm install -g @teambus/cli`
2. Connect the computer: `teambus pair`
3. Install the plugin:

   ```
   claude plugin marketplace add https://teambus.dev/claude-code.json
   claude plugin install team-bus@teambus
   ```

4. In each repository where you want it: `teambus use`. Before that, nothing about a repository is sent. To stop: `teambus use --none`.
5. Only if your agents may report from there: `teambus reporting on`. It explains what is shared and asks you.

## Update

- **The plugin:** `claude plugin marketplace update teambus`, then `claude plugin update team-bus@teambus`, and restart Claude Code. The first command is needed: without it, Claude Code does not know about a new version. Or turn on automatic updates for `teambus` in `/plugin`, under "Marketplaces".
- **The command:** `teambus update`. The plugin does not contain it.

## What it does

| Part | When | What |
|---|---|---|
| `SessionStart` hook | New, resumed, or compacted session | Shows the current state of the project, requests and handed over tasks from teammates to you, and who works on the same files or ticket |
| `UserPromptSubmit` hook | Before each prompt | Shows the state again, only if something changed. It adds up to a second. During an outage it waits up to 3 seconds, once a minute |
| MCP server | While Claude Code runs | Lets the agent read, report, say what it starts on, and ask a teammate. Keeps reports during an outage and sends them later |
| Skill `team-awareness` | When it fits | Tells the agent what to look for, and what to report |

## What is shared

- **To read:** the address of the repository and your access token. When the agent starts a session, also the branch, the name of the task, and the name and
  version of Claude Code. When it searches, its search words.
- **If reporting is on:** short statements that the agent writes, with your name and their source. If your company turns it on, a language model of Anthropic
  compares them, and their text is sent there.
- **Also with reporting on:** requests to one teammate, when your work needs something from them, and tasks that you hand over to one. In your workspace, only the two of you can read those. The agent tells you what it
  sent, and you can withdraw it.
- **Also with reporting on:** what the agent is working on right now: its goal, files, and ticket, with your name. Teammates in engineering who may read the repository see it until
  the work ends, or 30 minutes after the last sign of the agent. If you agreed to reporting before this was added, you are asked again.
- **Never by this plugin:** your prompts, the conversation, files, or the output of commands. The input of the hook contains your prompt. `teambus` takes only
  the session and the event from it.
- The agent decides what it writes. It can make mistakes, so it tells you what it shared.

**To hold back** certain topics or paths, put them into a file `.teambusignore` in the repository, one in each line. Reports, search words, and task names that contain
one are refused on your computer. Upper and lower case do not matter. There are no wildcards: a file with `*` in it stops all reports until it is corrected.
It is a safety net, not a guarantee: other words for the same thing get through.

**To stop:** `teambus reporting off` in the repository. Reports that are still waiting on your computer are not sent either. What was sent stays. To end reading,
too: `teambus use --none`, or `claude plugin disable team-bus@teambus`.

The [documentation](https://teambus.dev/docs/security) says who can read what.

## Permissions

Claude Code asks before the agent uses a tool of Team Bus. A plugin cannot change that. If you do not want to be asked, add this to your settings:

```json
{ "permissions": { "allow": ["mcp__plugin_team-bus_team-bus__*"] } }
```

## Without the plugin

A client that knows only MCP can start `teambus mcp` as its server. It gets short instructions with the same rules. No other client was tried yet. What is
different:

- Nothing is shown at the start by itself. The agent has to call `start_session` and `get_project_state`.
- Changes during a session are seen only when the agent asks again.
- The client has to start the server in the folder of the repository, or set `CLAUDE_PROJECT_DIR` to it. Otherwise Team Bus is "not used in this folder", or
  works for the wrong one.
- It depends more on the agent. Expect that it misses more.

## On a build server

Set `TEAMBUS_SERVER`, `TEAMBUS_TOKEN`, and `TEAMBUS_PROJECT` (the ID of the project). Nobody runs `teambus use` there. Agents report only with
`TEAMBUS_REPORTING=on`. That also shows teammates what the agent works on, under the name of the person whose token it is. Do not set `TEAMBUS_PROJECT` on your own computer: it holds for every repository.

## Claude Code on the web

Plugins from your computer are not available in Claude Code on the web.

## Source code

[github.com/teambus/cli](https://github.com/teambus/cli). Questions and bugs are welcome there.

## License

[MIT](LICENSE)
