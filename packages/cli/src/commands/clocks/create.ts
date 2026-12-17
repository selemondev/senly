import { CliError, nextStep } from "../../core/errors";
import { cli } from "../../core/runner";
import { defineCommand } from "../../framework/command";
import { t } from "../../framework/schema";
import {
	clockOptions,
	clockRequest,
	clockRows,
	clockSchema,
	connect,
	parseIsoDate,
	type TestClock,
	working,
} from "./app";

export default defineCommand({
	name: "create",
	summary: "Create a test clock",
	options: {
		...clockOptions,
		name: {
			type: "string",
			hint: "<NAME>",
			default: "Test clock",
			summary: "Set the label of the test clock",
		},
		time: {
			type: "string",
			hint: "<TIME>",
			summary: "Set the starting time as an ISO date; defaults to now",
		},
	},
	examples: [
		"npx @senly/cli clocks create",
		"npx @senly/cli clocks create --name Renewals --time 2030-01-31",
	],
	context: ["billing-file", "app"],
	result: t.object({
		clock: clockSchema,
		outcome: t.enum(["created"]),
	}),
	run: async (ctx) => {
		const { options, output } = ctx;
		const frozenTime =
			options.time === undefined
				? Math.floor(Date.now() / 1000)
				: parseIsoDate(options.time);
		if (frozenTime === null) {
			throw new CliError({
				reason: "invalid_time",
				message: `Can't read the time ${options.time}.`,
				rows: [
					["Expected", "an ISO date like 2030-01-31 or 2030-01-31T09:00:00Z"],
				],
				fix: {
					text: "Create a test clock at a date with:",
					command: cli("clocks", "create", "--time", "2030-01-31"),
				},
				data: { option: "time", value: options.time },
			});
		}
		const app = await connect(ctx, cli("clocks", "create"));
		const clock = await working(output, "Creating the test clock…", () =>
			clockRequest<TestClock>(app, "/test_clocks", {
				method: "POST",
				body: { name: options.name, frozen_time: frozenTime },
			}),
		);
		output.receipt("Created", clock.id);
		output.rows(clockRows(clock));
		return {
			json: { clock, outcome: "created" },
			text: clock.id,
			next: [
				nextStep(
					`Create customers with test_clock_id ${clock.id}, then advance the test clock`,
					cli("clocks", "advance", clock.id, "--to", "30d"),
				),
			],
		};
	},
});
