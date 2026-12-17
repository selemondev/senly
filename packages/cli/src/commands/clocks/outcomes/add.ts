import { CliError } from "../../../core/errors";
import { cli } from "../../../core/runner";
import { defineCommand } from "../../../framework/command";
import { t } from "../../../framework/schema";
import {
	clockArg,
	clockOptions,
	clockPath,
	clockRequest,
	clockSchema,
	connect,
	type TestClock,
	working,
} from "../app";

const KINDS = ["payment", "refund", "payout"] as const;
type Kind = (typeof KINDS)[number];

const isKind = (value: string): value is Kind =>
	KINDS.some((kind) => kind === value);

export default defineCommand({
	name: "add",
	summary: "Queue outcomes for the next payments, refunds or payouts",
	args: {
		...clockArg,
		outcomes: {
			summary:
				"Comma-separated outcomes: success, insufficient_funds, no_response, cancelled, wrong_pin",
			required: true,
		},
	},
	options: {
		...clockOptions,
		kind: {
			type: "string",
			hint: "<NAME>",
			default: "payment",
			summary: "Set what the outcomes apply to: payment, refund or payout",
		},
	},
	examples: [
		"npx @senly/cli clocks outcomes add clock_1 insufficient_funds,success",
		"npx @senly/cli clocks outcomes add clock_1 success --kind refund",
		"npx @senly/cli clocks outcomes add clock_1 insufficient_funds --kind payout",
	],
	notes: [
		"The next simulated payments, refunds or payouts on the test clock take these outcomes in order.",
	],
	context: ["billing-file", "app"],
	result: t.object({
		clock: clockSchema,
		outcome: t.enum(["queued"]),
	}),
	run: async (ctx) => {
		const { args, options, output } = ctx;
		const kind = options.kind;
		if (!isKind(kind)) {
			throw new CliError({
				reason: "invalid_kind",
				message: `Can't use --kind ${kind}.`,
				rows: [["Expected", "payment, refund or payout"]],
				fix: {
					text: "Queue refund outcomes with:",
					command: cli(
						"clocks",
						"outcomes",
						"add",
						args.clock,
						args.outcomes,
						"--kind",
						"refund",
					),
				},
				data: { option: "kind", value: kind },
			});
		}
		const outcomes = args.outcomes
			.split(",")
			.map((outcome) => outcome.trim())
			.filter(Boolean)
			.map((outcome) => ({ kind, outcome }));
		const rerun = cli("clocks", "outcomes", "add", args.clock, args.outcomes);
		const app = await connect(
			ctx,
			kind === "payment" ? rerun : `${rerun} --kind ${kind}`,
		);
		const noun = `${outcomes.length} ${kind} ${outcomes.length === 1 ? "outcome" : "outcomes"}`;
		const clock = await working(output, `Queueing ${noun}…`, () =>
			clockRequest<TestClock>(
				app,
				clockPath(args.clock, "outcomes"),
				{ method: "POST", body: { outcomes } },
				{ test_clock_id: args.clock, kind },
			),
		);
		output.receipt("Queued", noun);
		output.rows([
			[
				"Queue",
				clock.outcome_queue
					.map((item) => `${item.kind} ${item.outcome}`)
					.join(", "),
			],
		]);
		return {
			json: { clock, outcome: "queued" },
			text: clock.id,
		};
	},
});
