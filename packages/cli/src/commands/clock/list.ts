import { defineCommand } from "citty";

import { withSpinner } from "../../core/dev-app";
import { CliError, EXIT } from "../../core/errors";
import { createOutput } from "../../core/output";
import { cli } from "../../core/runner";
import { clockArgs, clockRequest, connect, type TestClock } from "./app";
import { iso } from "./errors";

interface ClockList {
	object: "list";
	data: TestClock[];
	has_more: boolean;
}

export default defineCommand({
	meta: { name: "list", description: "List test clocks" },
	args: {
		...clockArgs,
		limit: {
			type: "string",
			description: "How many clocks to show, 1 to 100",
			valueHint: "n",
			default: "20",
		},
	},
	run: async ({ args }) => {
		const output = createOutput({ json: args.json });
		const limit = Number(args.limit);
		if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
			throw new CliError({
				code: "INVALID_LIMIT",
				message: `Can't use --limit ${args.limit}`,
				why: "--limit takes a whole number from 1 to 100.",
				fix: cli("clock", "list", "--limit", "20"),
				exit: EXIT.usage,
			});
		}
		output.intro("Test clocks");
		const app = await connect(args, cli("clock", "list"));
		const list = await withSpinner(
			output,
			"Loading clocks",
			() =>
				clockRequest<ClockList>(app, `/test_clocks?limit=${limit}`, {
					method: "GET",
				}),
			(loaded) =>
				loaded.data.length === 1 ? "1 clock" : `${loaded.data.length} clocks`,
		);
		if (list.data.length > 0) {
			output.table([
				["id", "name", "time", "status"],
				...list.data.map((clock) => [
					clock.id,
					clock.name,
					iso(clock.frozen_time),
					clock.status,
				]),
			]);
		}
		output.outro(
			list.data.length === 0
				? `No test clocks. Create one with ${cli("clock", "create")}`
				: list.has_more
					? `Showing the first ${limit}`
					: "That's all of them",
		);
		output.result(list);
	},
});
