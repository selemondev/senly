import { CliError } from "../core/errors";
import { cli } from "../core/runner";
import { defineCommand } from "../framework/command";
import {
	describeAll,
	describeCommand,
	type HelpDocument,
	searchCommands,
} from "../framework/describe";
import { helpTable, renderHelp } from "../framework/help";
import { resolveCommand, unknownCommand } from "../framework/parse";
import { t } from "../framework/schema";

const listing = (document: HelpDocument, columns: number): string => {
	const rows = document.commands.map((doc): [string, string] => [
		doc.path.join(" "),
		doc.summary,
	]);
	return helpTable(rows, columns)
		.map((row) => row.slice(2))
		.join("\n");
};

export default defineCommand({
	name: "help",
	summary: "Show help for a command, list every command or search them",
	args: {
		command: {
			summary: "Command to describe, or search followed by words to look for",
			variadic: true,
		},
	},
	options: {
		all: {
			type: "boolean",
			summary: "List every command with its arguments, options and result",
		},
	},
	examples: [
		"npx @senly/cli help migrate",
		"npx @senly/cli help clocks create",
		"npx @senly/cli help --all --json",
		"npx @senly/cli help search test clock",
	],
	notes: [
		"help search prints up to 10 commands that match the words, ranked by where the words appear. It reads no network.",
		"With --json, help <command> prints the same document as <command> --help --json.",
	],
	result: t.any("Command document, command list or search results"),
	run: async ({ args, options, root, output, mode }) => {
		const [first, ...rest] = args.command;
		const columns = mode.stdout.tty
			? mode.stdout.columns
			: Number.POSITIVE_INFINITY;
		if (first === "search") {
			const query = rest.join(" ").trim();
			if (query === "") {
				throw new CliError({
					reason: "invalid_arguments",
					message: "Missing words to search for in help search.",
					fix: {
						text: "Search with:",
						command: cli("help", "search", "checkout"),
					},
				});
			}
			const results = searchCommands(await describeAll(root), query);
			if (!mode.json) {
				if (results.length === 0) {
					output.print(`No commands match ${query}.`);
					return;
				}
				output.print(
					helpTable(
						results.map((hit) => [hit.command, hit.summary]),
						columns,
					)
						.map((row) => row.slice(2))
						.join("\n"),
				);
				return;
			}
			return { json: { query, results } };
		}
		if (options.all) {
			const document = await describeAll(root);
			if (!mode.json) {
				output.print(listing(document, columns));
				return;
			}
			return { json: { ...document } };
		}
		const resolved = await resolveCommand(root, args.command);
		if (resolved.unknown !== undefined) {
			throw unknownCommand(resolved.path, resolved.unknown, resolved.cmd);
		}
		if (mode.json) {
			return { json: { ...describeCommand(resolved.cmd, resolved.path) } };
		}
		output.print(
			renderHelp(
				resolved.cmd,
				resolved.path,
				mode.out,
				mode.stdout.tty ? mode.stdout.columns : Number.POSITIVE_INFINITY,
			).trimEnd(),
		);
	},
});
