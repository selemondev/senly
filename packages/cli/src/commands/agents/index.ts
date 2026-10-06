import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";

import { confirm, isCancel, multiselect } from "@clack/prompts";
import { defineCommand } from "citty";

import { CliError, EXIT } from "../../core/errors";
import { sharedArgs } from "../../core/flags";
import { createOutput } from "../../core/output";
import { detectProject, runCommand } from "../../core/project";
import { HEADLESS_AGENTS } from "../ai";
import {
	AGENT_IDS,
	AGENT_LABELS,
	type AgentId,
	detectAgents,
	isAgentId,
	planAgentFiles,
	readSavedAgents,
} from "./targets";

const parseAgentFlag = (
	value: string,
	cli: (argv: string[]) => string,
): AgentId[] => {
	const ids = [
		...new Set(
			value
				.split(",")
				.map((id) => id.trim())
				.filter((id) => id !== ""),
		),
	];
	const unknown = ids.filter((id) => !isAgentId(id));
	if (ids.length === 0 || unknown.length > 0) {
		throw new CliError({
			code: "UNKNOWN_AGENT",
			message:
				unknown.length > 0
					? `Unknown agent: ${unknown.join(", ")}`
					: "No agent given",
			why: `--agent takes a comma-separated list of: ${AGENT_IDS.join(", ")}.`,
			fix: cli(["agents", "--agent", "claude,codex"]),
			exit: EXIT.usage,
		});
	}
	return ids.filter(isAgentId);
};

export default defineCommand({
	meta: {
		name: "agents",
		description: "Teach your coding agents how to use Senly in this project",
	},
	args: {
		...sharedArgs,
		agent: {
			type: "string",
			description: `Agents to set up, comma-separated (${AGENT_IDS.join(", ")})`,
			valueHint: "ids",
		},
	},
	run: async ({ args }) => {
		const output = createOutput({ json: args.json });
		output.intro("Senly for coding agents");
		const cwd = resolve(args.cwd ?? process.cwd());
		const { packageManager } = await detectProject(cwd);
		const cli = (argv: string[]) =>
			runCommand(packageManager, "@senly/cli", argv).join(" ");
		const interactive =
			!args.json &&
			!args.yes &&
			process.stdin.isTTY === true &&
			process.stdout.isTTY === true;

		let agents: AgentId[];
		if (args.agent !== undefined) {
			agents = parseAgentFlag(args.agent, cli);
		} else {
			const saved = await readSavedAgents(cwd);
			const defaults = saved.length > 0 ? saved : detectAgents(cwd);
			if (interactive) {
				const picked = await multiselect<AgentId>({
					message: "Which coding agents should know about Senly?",
					options: AGENT_IDS.map((id) => ({
						value: id,
						label: AGENT_LABELS[id],
					})),
					initialValues: defaults,
					required: true,
				});
				if (isCancel(picked)) {
					output.outro("Nothing written.");
					return;
				}
				agents = picked;
			} else if (defaults.length > 0) {
				agents = defaults;
			} else {
				throw new CliError({
					code: "NO_AGENT",
					message: "No coding agent selected",
					why: "senly.json has no agents and none were found in this project.",
					fix: cli(["agents", "--agent", "claude,codex", "--yes"]),
					exit: EXIT.usage,
				});
			}
		}

		const changes = (await planAgentFiles(cwd, agents, packageManager)).filter(
			(change) => change.before !== change.after,
		);
		if (changes.length === 0) {
			output.outro("Already set up");
			output.result({ agents, written: [] });
			return;
		}

		output.step("Files");
		for (const change of changes)
			output.diff(change.path, change.before, change.after);

		if (!args.yes) {
			if (!interactive) {
				throw new CliError({
					code: "CONFIRM_REQUIRED",
					message: "Not writing agent files without confirmation",
					why: "There's no terminal to ask in and --yes wasn't passed.",
					fix: cli(["agents", "--agent", agents.join(","), "--yes"]),
					exit: EXIT.refused,
				});
			}
			const ok = await confirm({
				message: `Write ${changes.length} ${changes.length === 1 ? "file" : "files"}?`,
			});
			if (isCancel(ok) || !ok) {
				output.outro("Nothing written.");
				return;
			}
		}

		for (const change of changes) {
			const path = join(cwd, change.path);
			await mkdir(dirname(path), { recursive: true });
			await writeFile(path, change.after);
			output.success(change.path);
		}
		if (HEADLESS_AGENTS.some((agent) => agents.includes(agent))) {
			output.note(
				cli(["ai", '"add a yearly plan"']),
				"Hand your agent a billing task",
			);
		}
		output.outro(
			`${agents.map((id) => AGENT_LABELS[id]).join(", ")} now ${agents.length === 1 ? "follows" : "follow"} the Senly rules.`,
		);
		output.result({ agents, written: changes.map((change) => change.path) });
	},
});
