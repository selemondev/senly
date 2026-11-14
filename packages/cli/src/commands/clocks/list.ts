import { CliError, nextStep } from "../../core/errors";
import { cli } from "../../core/runner";
import { defineCommand } from "../../framework/command";
import { t } from "../../framework/schema";
import {
	clockOptions,
	clockRequest,
	clockSchema,
	connect,
	type TestClock,
	working,
} from "./app";
import { iso } from "./errors";

interface ClockList {
	object: "list";
	data: TestClock[];
	has_more: boolean;
}

export default defineCommand({
	name: "list",
	summary: "List test clocks",
	options: {
		...clockOptions,
		limit: {
			type: "string",
			short: "n",
			hint: "<NUMBER>",
			default: "20",
			summary: "Set how many test clocks to show, 1 to 100",
		},
	},
	examples: [
		"npx @senly/cli clocks list",
		"npx @senly/cli clocks list -n 5 --json",
	],
	context: ["billing-file", "app"],
	result: t.object({ clocks: t.array(clockSchema) }),
	run: async (ctx) => {
		const { options, output } = ctx;
		const limit = Number(options.limit);
		if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
			throw new CliError({
				reason: "invalid_limit",
				message: `Can't use --limit ${options.limit}.`,
				rows: [["Expected", "a whole number from 1 to 100"]],
				fix: {
					text: "List 20 test clocks with:",
					command: cli("clocks", "list", "--limit", "20"),
				},
				data: { option: "limit", value: options.limit },
			});
		}
		const app = await connect(ctx, cli("clocks", "list"));
		const list = await working(output, "Reading the test clocks…", () =>
			clockRequest<ClockList>(app, `/test_clocks?limit=${limit}`, {
				method: "GET",
			}),
		);
		if (list.data.length === 0) {
			output.progress("No test clocks.");
			return {
				json: { clocks: [] },
				next: [nextStep("Create a test clock", cli("clocks", "create"))],
			};
		}
		output.table(
			["id", "name", "time", "status"],
			list.data.map((clock) => [
				clock.id,
				clock.name,
				iso(clock.frozen_time),
				clock.status,
			]),
		);
		if (list.has_more) {
			output.progress(`Showing the first ${limit} test clocks.`);
		}
		return { json: { clocks: list.data } };
	},
});
