import { defineCommand } from "../framework/command";
import { renderHelp } from "../framework/help";
import { resolveCommand, unknownCommand } from "../framework/parse";

export default defineCommand({
	name: "help",
	summary: "Show help for a command",
	args: {
		command: { summary: "Command to describe", variadic: true },
	},
	examples: [
		"npx @senly/cli help migrate",
		"npx @senly/cli help clocks create",
	],
	run: async ({ args, root, output, mode }) => {
		const resolved = await resolveCommand(root, args.command);
		if (resolved.unknown !== undefined) {
			throw unknownCommand(resolved.path, resolved.unknown, resolved.cmd);
		}
		output.print(renderHelp(resolved.cmd, resolved.path, mode.out).trimEnd());
	},
});
