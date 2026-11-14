import { isShell, renderCompletion, SHELLS } from "../core/completion";
import { CliError } from "../core/errors";
import { cli } from "../core/runner";
import { defineCommand } from "../framework/command";
import { describeAll } from "../framework/describe";
import { t } from "../framework/schema";

export default defineCommand({
	name: "completion",
	summary: "Print shell completion for bash, zsh or fish",
	group: "Settings",
	args: {
		shell: {
			summary: `Shell to complete: ${SHELLS.join(", ")}`,
			required: true,
		},
	},
	examples: [
		"npx @senly/cli completion bash",
		"npx @senly/cli completion zsh",
		"npx @senly/cli completion fish",
	],
	notes: [
		"Prints the script on stdout. The completion applies to the senly command, which a project installs with @senly/cli.",
	],
	result: t.object({
		shell: t.enum(SHELLS),
		script: t.string("Completion script"),
	}),
	run: async ({ args, root }) => {
		const shell = args.shell;
		if (!isShell(shell)) {
			throw new CliError({
				reason: "unknown_shell",
				message: `Can't complete for ${shell}.`,
				rows: [["Expected", SHELLS.join(", ")]],
				fix: {
					text: "Print the bash script with:",
					command: cli("completion", "bash"),
				},
				data: { value: shell },
			});
		}
		const script = renderCompletion(shell, await describeAll(root));
		return { json: { shell, script }, text: script.trimEnd() };
	},
});
