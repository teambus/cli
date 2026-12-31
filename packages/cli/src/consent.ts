import { connect, findChoice, findProject, plain, Problem, type Tools } from './commands.js';
import { NoAddress } from './git.js';
import { mayReport, mustAgreeAgain, withPlace } from './rules.js';

export class NotUsedHere extends Problem {}

const NOT_USED = 'Team Bus is not used in this folder, and nothing about it was sent. Go on without it. If the user wants it here, they can run: teambus use';

/**
 * Before anything is sent. A plugin runs in every repository, also in private ones that are nobody's business.
 * With a token from the environment, the company is known only after the server was asked.
 */
export async function checkUsedHere(tools: Tools, workspaceId?: string): Promise<void> {
  const company = workspaceId ?? (tools.env['TEAMBUS_TOKEN'] ? undefined : (await tools.settings.read()).identity?.workspaceId);
  if (!company) return;
  try {
    if ((await findChoice(tools, company)).chosen) return;
  } catch (error) {
    // Without an address, nobody can have chosen a project for it.
    if (!(error instanceof NoAddress)) throw error;
  }
  throw new NotUsedHere(NOT_USED);
}

export const REPORTING_OFF = 'Reporting is off in this repository, so nothing was shared. Go on with your work. The user can turn it on in their own terminal: teambus reporting on';
export const AGREE_AGAIN = 'Reporting was on here, but now it also shows teammates what is being worked on. So it is off until the user has read that and agreed again: teambus reporting on';

/** Shows or changes whether agents may report from here. */
export async function reporting(tools: Tools, wanted: string | undefined): Promise<void> {
  const { settings, env, print, ask } = tools;
  if (wanted !== undefined && wanted !== 'on' && wanted !== 'off') throw new Problem('Say teambus reporting, teambus reporting on, or teambus reporting off');
  if (env['TEAMBUS_TOKEN'] && env['TEAMBUS_PROJECT']) throw new Problem('With TEAMBUS_PROJECT, this is decided by TEAMBUS_REPORTING: on or off.');
  const { identity } = await settings.read();
  const { memberId, workspaceId } = env['TEAMBUS_TOKEN'] || !identity ? await connect(tools).then(({ agent }) => ({ memberId: agent.memberId, workspaceId: agent.workspace.id })) : identity;
  const { place, chosen } = await findChoice(tools, workspaceId);
  const save = (projectId: string | undefined) =>
    settings.update((current) => ({
      ...current, agreed: { ...current.agreed, [memberId]: withPlace(current.agreed[memberId], place, projectId) },
      reporting: { ...current.reporting, [memberId]: withPlace(current.reporting[memberId], place, undefined) },
    }));
  if (wanted === 'off') {
    await save(undefined);
    return print('Reporting is off here. Reports that are still waiting are not sent either. To remove them: teambus queue clear\nWhat was already sent stays in Team Bus. What an agent is working on right now disappears from there within 30 minutes.');
  }
  if (wanted === undefined) {
    if (chosen && (await mustAgreeAgain(tools, { memberId, place, projectId: chosen }))) return print(AGREE_AGAIN);
    return print(`Reporting is ${chosen && (await mayReport(tools, { memberId, place, projectId: chosen })) ? 'on' : 'off'} here.`);
  }

  if (!chosen) throw new Problem('Choose the project first: teambus use');
  const active = await findProject(tools, await connect(tools));
  if (active.status !== 'chosen') throw new Problem('The chosen project is not available to you any more. Run: teambus use');
  const name = plain(active.project.name);
  for (const line of [
    `Coding agents that work in ${active.repository ? plain(active.repository) : 'this folder'} will report to the project "${name}" by themselves.`,
    '',
    'Shared:      short statements that an agent writes: decisions, blockers, temporary limits, discoveries. With your name, the repository, and the source.',
    '             Also requests to one teammate, such as a question that your work needs answered. In your workspace, only the two of you can read those.',
    '             The same goes for a task that you hand over to one teammate: what is done, the branch, tests, and the step that is left.',
    '             And what an agent is working on right now: its goal, files, and ticket, with your name. Only teammates in engineering who may read the repository',
    '             see that. It disappears when the work ends, or 30 minutes after the last sign of the agent, and is deleted within about a day after that.',
    '             For each overlap you are told about, Team Bus keeps only that it told you, and whether you say that it helped.',
    `Who reads:   everybody in the project "${name}". An admin can also open the project to people outside engineering, now or later.`,
    '             If your company turns it on, a language model of Anthropic compares the statements. Their text is then sent there.',
    'Not shared:  your prompts, the conversation, files, and the output of commands. Reports that seem to contain a password or key are refused.',
    '             An agent decides what to write, so it can still mention something that you would not.',
    'To hold back: put words or paths into a file .teambusignore in the repository, one in each line, without wildcards. Reports that contain one are refused.',
    'To stop:     teambus reporting off',
    '',
  ]) print(line);
  if (!ask) throw new Problem('Nothing was changed. Only a person can agree to this. Run it in a terminal of your own.');
  if ((await ask('Turn it on? Write yes: ')).trim().toLowerCase() !== 'yes') return print('Nothing was changed.');
  await save(active.project.id);
  print('Reporting is on here.');
}
