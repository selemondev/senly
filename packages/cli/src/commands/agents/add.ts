import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import { canceled, CliError, nextStep } from "../../core/errors";
import { detectProject, runCommand } from "../../core/project";
import { noteRun } from "../../core/telemetry";
import { defineCommand } from "../../framework/command";
import { t } from "../../framework/schema";
import { HEADLESS_AGENTS } from "./run";
import {
	AGENT_IDS,
	AGENT_LABELS,
	type AgentId,
	defaultAgentSelection,
	findBillingPath,
	parseAgentList,
	planAgentFiles,
} from "./targets";

export default defineCommand({
	name: "add",
	summary: "Add the Senly rules and skill to coding agent files",
	options: {
		agent: {
			type: "string",
			hint: "<AGENT>",
			summary: `Set up these agents, comma-separated (${AGENT_IDS.join(", ")})`,
		},
		yes: {
			type: "boolean",
			short: "y",
			summary: "Write the files without asking",
		},
	},
	examples: [
		"npx @senly/cli agents add",
		"npx @senly/cli agents add --agent claude,codex --yes",
	],
	notes: [
		"Without --agent, the agents saved in senly.json or found in the project are used.",
		"Existing text outside the Senly markers is kept.",
	],
	context: ["billing-file", "project"],
	result: t.object({
		agents: t.array(t.enum(AGENT_IDS)),
		files: t.array(t.string("Paths written, relative to the project")),
		outcome: t.enum(["created", "updated", "unchanged"]),
	}),
	run: async ({ options, cwd, output, mode, prompts }) => {
		const { packageManager } = await detectProject(cwd);
		const cli = (argv: string[]) =>
			runCommand(packageManager, "@senly/cli", argv).join(" ");
		const ask = mode.interactive && !options.yes;

		let agents: AgentId[];
		if (options.agent !== undefined) {
			agents = parseAgentList(options.agent, {
				allowEmpty: false,
				fix: cli(["agents", "add", "--agent", "claude,codex"]),
			});
		} else {
			const defaults = await defaultAgentSelection(cwd);
			if (ask) {
				agents = await prompts.multiselect<AgentId>({
					option: "--agent",
					hint: "claude,codex",
					message: "Coding agents",
					options: AGENT_IDS.map((id) => ({
						value: id,
						label: AGENT_LABELS[id],
					})),
					initialValues: defaults,
					required: true,
				});
			} else if (defaults.length > 0) {
				agents = defaults;
			} else {
				throw new CliError({
					reason: "missing_agent",
					message: "Can't set up agents. No coding agent is selected.",
					why: "senly.json has no agents and none were found in this project.",
					fix: {
						text: "Pass the agents, then run:",
						command: cli(["agents", "add", "--agent", "claude,codex", "--yes"]),
					},
				});
			}
		}
		noteRun({ agents });

		output.progress("Reading the agent files…");
		const changes = (
			await planAgentFiles(
				cwd,
				agents,
				packageManager,
				await findBillingPath(cwd, options.config),
			)
		).filter((change) => change.before !== change.after);
		if (changes.length === 0) {
			output.success("Agent files are up to date.");
			return { json: { agents, files: [], outcome: "unchanged" } };
		}

		for (const change of changes)
			output.diff(change.path, change.before, change.after);

		if (!options.yes) {
			const ok = await prompts.confirm({
				option: "--yes",
				rerun: cli(["agents", "add", "--agent", agents.join(",")]),
				message: `Write ${changes.length} ${changes.length === 1 ? "file" : "files"}?`,
			});
			if (!ok) throw canceled("No files were written.");
		}

		for (const change of changes) {
			const path = join(cwd, change.path);
			await mkdir(dirname(path), { recursive: true });
			await writeFile(path, change.after);
			output.receipt(
				change.before === null ? "Created" : "Updated",
				change.path,
			);
		}
		const files = changes.map((change) => change.path);
		return {
			json: {
				agents,
				files,
				outcome: changes.some((change) => change.before !== null)
					? "updated"
					: "created",
			},
			text: files.join("\n"),
			next: HEADLESS_AGENTS.some((agent) => agents.includes(agent))
				? [
						nextStep(
							"Hand the agent a billing task",
							cli(["agents", "run", '"add a yearly plan"']),
						),
					]
				: [],
		};
	},
});
