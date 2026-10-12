import { defineCommand } from "citty";

import { withSpinner } from "../../core/dev-app";
import { CliError, EXIT } from "../../core/errors";
import { createOutput } from "../../core/output";
import { cli } from "../../core/runner";
import {
	clockArgs,
	clockRequest,
	connect,
	parseIsoDate,
	showClock,
	type TestClock,
} from "./app";

export default defineCommand({
	meta: { name: "create", description: "Create a test clock" },
	args: {
		...clockArgs,
		name: {
			type: "string",
			description: "A label for the clock",
			valueHint: "name",
			default: "Test clock",
		},
		time: {
			type: "string",
			description: "The clock's starting time as an ISO date (default: now)",
			valueHint: "date",
		},
	},
	run: async ({ args }) => {
		const output = createOutput({ json: args.json });
		const frozenTime =
			args.time === undefined
				? Math.floor(Date.now() / 1000)
				: parseIsoDate(args.time);
		if (frozenTime === null) {
			throw new CliError({
				code: "INVALID_TIME",
				message: `Can't read the time ${args.time}`,
				why: "--time takes an ISO date, like 2030-01-31 or 2030-01-31T09:00:00Z.",
				fix: cli("clock", "create", "--time", "2030-01-31"),
				exit: EXIT.usage,
			});
		}
		output.intro("Create a test clock");
		const app = await connect(args, cli("clock", "create"));
		const clock = await withSpinner(
			output,
			"Creating the clock",
			() =>
				clockRequest<TestClock>(app, "/test_clocks", {
					method: "POST",
					body: { name: args.name, frozen_time: frozenTime },
				}),
			(created) => `Created ${created.id}`,
		);
		showClock(output, clock);
		output.outro(
			`Create customers with test_clock_id ${clock.id}, then run ${cli("clock", "advance", clock.id, "--to", "30d")}`,
		);
		output.result(clock);
	},
});
