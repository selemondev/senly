import { formatDuration, parseTimeout } from "../../core/duration";
import { cli, quote } from "../../core/runner";
import { defineCommand } from "../../framework/command";
import { t } from "../../framework/schema";
import {
	clockArg,
	clockOptions,
	clockPath,
	clockRequest,
	clockRows,
	clockSchema,
	connect,
	type TestClock,
	working,
} from "./app";
import { iso } from "./errors";
import { waitForClock } from "./wait";

const POLL_MS = 1000;

export default defineCommand({
	name: "inspect",
	summary: "Show a test clock",
	args: clockArg,
	options: {
		...clockOptions,
		wait: {
			type: "boolean",
			negatable: true,
			default: false,
			summary: "Wait until the test clock is ready or failed",
		},
		timeout: {
			type: "string",
			hint: "<DURATION>",
			default: "2m",
			summary: "Set how long --wait waits before giving up, such as 30s or 2m",
		},
	},
	examples: [
		"npx @senly/cli clocks inspect clock_1",
		"npx @senly/cli clocks inspect clock_1 --wait --timeout 2m",
	],
	notes: [
		"Without --wait the command prints the state it reads and exits 0, even while the test clock advances.",
	],
	context: ["billing-file", "app"],
	result: t.object({ clock: clockSchema }),
	run: async (ctx) => {
		const { args, options, output } = ctx;
		const typed = cli("clocks", "inspect", args.clock);
		const timeoutMs = parseTimeout(options.timeout, {
			text: "Wait up to 2 minutes with:",
			command: `${typed} --wait --timeout 2m`,
		});
		const app = await connect(ctx, options.wait ? `${typed} --wait` : typed);
		const resume = [
			`${typed} --wait`,
			...(options.url === undefined ? [] : ["--url", quote(options.url)]),
		].join(" ");
		const clock = options.wait
			? await working(
					output,
					`Waiting up to ${formatDuration(timeoutMs)} for test clock ${args.clock}…`,
					() =>
						waitForClock({
							app,
							id: args.clock,
							timeoutMs,
							intervalMs: POLL_MS,
							resume,
						}),
				)
			: await working(output, `Reading test clock ${args.clock}…`, () =>
					clockRequest<TestClock>(
						app,
						clockPath(args.clock),
						{ method: "GET" },
						{ test_clock_id: args.clock },
					),
				);
		output.table(
			["id", "name", "time", "status"],
			[[clock.id, clock.name, iso(clock.frozen_time), clock.status]],
		);
		output.rows([
			...clockRows(clock).filter(([label]) => label === "Advancing to"),
			...(clock.outcome_queue.length === 0
				? []
				: [
						[
							"Queue",
							clock.outcome_queue
								.map((item) => `${item.kind} ${item.outcome}`)
								.join(", "),
						] satisfies [string, string],
					]),
		]);
		return { json: { clock } };
	},
});
