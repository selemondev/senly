import { rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { confirmDestructive } from "../../core/confirm";
import { cli, projectFlags } from "../../core/runner";
import { defineCommand } from "../../framework/command";
import { t } from "../../framework/schema";
import {
	AGENT_IDS,
	agentStates,
	parseAgentList,
	planAgentRemoval,
} from "./targets";

export default defineCommand({
	name: "remove",
	summary: "Remove the Senly rules and skill from coding agent files",
	options: {
		agent: {
			type: "string",
			hint: "<AGENT>",
			summary: `Remove these agents, comma-separated (${AGENT_IDS.join(", ")}); defaults to every agent with Senly rules`,
		},
		yes: {
			type: "boolean",
			short: "y",
			summary: "Change the files without asking",
		},
	},
	examples: [
		"npx @senly/cli agents remove",
		"npx @senly/cli agents remove --agent codex --yes",
	],
	notes: [
		"Only the text between the Senly markers is removed. A file left empty is deleted.",
	],
	context: ["billing-file", "project"],
	result: t.object({
		agents: t.array(t.enum(AGENT_IDS)),
		files: t.array(t.string("Paths changed, relative to the project")),
		outcome: t.enum(["removed", "unchanged"]),
	}),
	run: async ({ options, cwd, output, prompts }) => {
		const agents =
			options.agent === undefined
				? (await agentStates(cwd))
						.filter((state) => state.installed)
						.map((state) => state.id)
				: parseAgentList(options.agent, {
						allowEmpty: false,
						fix: cli(
							"agents",
							"remove",
							"--agent",
							"claude,codex",
							...projectFlags(options),
						),
					});
		const changes = await planAgentRemoval(cwd, agents);
		if (changes.length === 0) {
			output.success("No Senly rules to remove.");
			return { json: { agents, files: [], outcome: "unchanged" } };
		}
		for (const change of changes) {
			output.diff(change.path, change.before, change.after ?? "");
		}
		const rerun = cli(
			"agents",
			"remove",
			"--agent",
			agents.join(","),
			...projectFlags(options),
			"--yes",
		);
		await confirmDestructive(
			{ output, prompts, yes: options.yes },
			{
				action: `change ${changes.length} ${changes.length === 1 ? "file" : "files"}`,
				question: `Remove the Senly rules from ${changes.length} ${changes.length === 1 ? "file" : "files"}?`,
				rerun,
				effects: changes.map((change) => change.path),
			},
		);
		for (const change of changes) {
			const path = join(cwd, change.path);
			if (change.after === null) await rm(path);
			else await writeFile(path, change.after);
			output.receipt(
				change.after === null ? "Deleted" : "Updated",
				change.path,
			);
		}
		const files = changes.map((change) => change.path);
		return {
			json: { agents, files, outcome: "removed" },
			text: files.join("\n"),
		};
	},
});
