import { defineCommand } from "citty";

import { withSpinner } from "../../core/dev-app";
import { CliError, EXIT } from "../../core/errors";
import { createOutput } from "../../core/output";
import { cli } from "../../core/runner";
import {
	clockArgs,
	clockPath,
	clockRequest,
	connect,
	idArg,
	type TestClock,
} from "./app";

const KINDS = ["payment", "refund"] as const;
type Kind = (typeof KINDS)[number];

const isKind = (value: string): value is Kind =>
	KINDS.some((kind) => kind === value);

export default defineCommand({
	meta: {
		name: "outcomes",
		description:
			"Queue the results of the clock's next simulated payments or refunds, in order",
	},
	args: {
		...clockArgs,
		id: idArg,
		outcomes: {
			type: "positional",
			description:
				"Comma-separated outcomes: success, insufficient_funds, no_response, cancelled, wrong_pin",
			required: true,
		},
		kind: {
			type: "string",
			description: "What the outcomes apply to: payment or refund",
			valueHint: "kind",
			default: "payment",
		},
	},
	run: async ({ args }) => {
		const output = createOutput({ json: args.json });
		const kind = args.kind;
		if (!isKind(kind)) {
			throw new CliError({
				code: "INVALID_KIND",
				message: `Unknown kind: ${kind}`,
				why: `--kind is one of: ${KINDS.join(", ")}.`,
				fix: cli(
					"clock",
					"outcomes",
					args.id,
					args.outcomes,
					"--kind",
					"refund",
				),
				exit: EXIT.usage,
			});
		}
		const outcomes = args.outcomes
			.split(",")
			.map((outcome) => outcome.trim())
			.filter(Boolean)
			.map((outcome) => ({ kind, outcome }));
		output.intro("Queue simulated outcomes");
		const rerun = cli("clock", "outcomes", args.id, args.outcomes);
		const app = await connect(
			args,
			kind === "payment" ? rerun : `${rerun} --kind ${kind}`,
		);
		const clock = await withSpinner(
			output,
			`Queueing ${outcomes.length} ${kind} outcome${outcomes.length === 1 ? "" : "s"}`,
			() =>
				clockRequest<TestClock>(
					app,
					clockPath(args.id, "outcomes"),
					{ method: "POST", body: { outcomes } },
					{ test_clock_id: args.id, kind },
				),
			(updated) =>
				`Queued: ${updated.outcome_queue.map((item) => `${item.kind} ${item.outcome}`).join(", ")}`,
		);
		output.outro("The next simulated payments take these outcomes in order");
		output.result(clock);
	},
});
