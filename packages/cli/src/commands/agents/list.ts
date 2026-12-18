import { nextStep } from "../../core/errors";
import { cli, projectFlags } from "../../core/runner";
import { defineCommand } from "../../framework/command";
import { t } from "../../framework/schema";
import { AGENT_IDS, AGENT_LABELS, agentStates, detectAgents } from "./targets";

export default defineCommand({
	name: "list",
	summary:
		"List coding agents and whether the project has Senly rules for them",
	examples: ["npx @senly/cli agents list", "npx @senly/cli agents list --json"],
	context: ["billing-file", "project"],
	result: t.object({
		agents: t.array(
			t.object({
				id: t.enum(AGENT_IDS),
				name: t.string("Agent name"),
				installed: t.boolean(
					"Whether the project has Senly rules for the agent",
				),
				files: t.array(t.string("Path relative to the project")),
			}),
		),
	}),
	run: async ({ cwd, output, mode, options }) => {
		const states = await agentStates(cwd);
		if (mode.interactive && mode.stdout.tty) {
			const detected = new Set(detectAgents(cwd));
			const installed = states.filter((state) => state.installed);
			output.step(
				`${installed.length} of ${states.length} agents have Senly rules`,
			);
			output.rows(
				states.map((state) => {
					const label = AGENT_LABELS[state.id];
					const status = state.installed
						? `Added · ${state.files.join(", ")}`
						: detected.has(state.id)
							? "Detected · no rules"
							: "Not added";
					return [label, status];
				}),
			);
		} else
			output.table(
				["id", "name", "status", "files"],
				states.map((state) => [
					state.id,
					AGENT_LABELS[state.id],
					state.installed ? "added" : "not added",
					state.files.join(","),
				]),
			);
		return {
			json: {
				agents: states.map((state) => ({
					...state,
					name: AGENT_LABELS[state.id],
				})),
			},
			next: states.some((state) => state.installed)
				? []
				: [
						nextStep(
							"Add the Senly rules",
							cli("agents", "add", ...projectFlags(options)),
						),
					],
		};
	},
});
