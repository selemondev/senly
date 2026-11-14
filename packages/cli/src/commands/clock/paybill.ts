import { CliError } from "../../core/errors";
import { cli } from "../../core/runner";
import { defineCommand } from "../../framework/command";
import { t } from "../../framework/schema";
import {
	clockArg,
	clockOptions,
	clockPath,
	clockRequest,
	connect,
	working,
} from "./app";

interface PaybillResult {
	trans_id: string;
	accepted: boolean;
	result_code: string;
	matched: boolean;
	invoice_id: string | null;
}

export default defineCommand({
	name: "paybill",
	summary: "Pay the open bill of a test clock customer",
	args: clockArg,
	options: {
		...clockOptions,
		account: {
			type: "string",
			hint: "<VALUE>",
			required: true,
			summary:
				"Set the account number the customer types, usually an invoice number",
		},
		amount: {
			type: "string",
			hint: "<AMOUNT>",
			required: true,
			summary: "Set the amount, in the currency's minor unit",
		},
		phone: {
			type: "string",
			hint: "<PHONE>",
			required: true,
			summary: "Set the paying phone number",
		},
	},
	examples: [
		"npx @senly/cli clock paybill clock_1 --account INV-0001 --amount 2500 --phone 254708000001",
	],
	context: ["billing-file", "app"],
	result: t.object({
		payment: t.object({
			trans_id: t.string("Simulated transaction ID"),
			accepted: t.boolean("Whether validation accepted the payment"),
			result_code: t.string(),
			matched: t.boolean("Whether an invoice matched the account"),
			invoice_id: t.nullable(t.string()),
		}),
		outcome: t.enum(["accepted", "rejected"]),
	}),
	run: async (ctx) => {
		const { args, options, output } = ctx;
		const rerun = cli(
			"clock",
			"paybill",
			args.clock,
			"--account",
			options.account,
			"--amount",
			options.amount,
			"--phone",
			options.phone,
		);
		const amount = Number(options.amount);
		if (!Number.isSafeInteger(amount) || amount < 1) {
			throw new CliError({
				reason: "invalid_amount",
				message: `Can't use --amount ${options.amount}.`,
				rows: [
					["Expected", "a whole number above 0, in the currency's minor unit"],
				],
				fix: {
					text: "Pay 100 with:",
					command: cli(
						"clock",
						"paybill",
						args.clock,
						"--account",
						options.account,
						"--amount",
						"100",
						"--phone",
						options.phone,
					),
				},
				data: { option: "amount", value: options.amount },
			});
		}
		const app = await connect(ctx, rerun);
		const result = await working(
			output,
			`Paying ${amount} to account ${options.account}…`,
			() =>
				clockRequest<PaybillResult>(
					app,
					clockPath(args.clock, "paybill"),
					{
						method: "POST",
						body: {
							account: options.account,
							amount,
							phone: options.phone,
						},
					},
					{ test_clock_id: args.clock },
				),
		);
		output.receipt("Sent", result.trans_id);
		if (result.accepted) {
			output.rows([
				[
					"Invoice",
					result.matched
						? (result.invoice_id ?? "matched")
						: "no invoice matched the account; recorded as unmatched",
				],
			]);
		}
		return {
			json: {
				payment: result,
				outcome: result.accepted ? "accepted" : "rejected",
			},
			text: result.trans_id,
			warnings: result.accepted
				? []
				: [
						{
							reason: "payment_rejected",
							message: `Validation rejected the payment with result code ${result.result_code}. No confirmation was sent.`,
						},
					],
		};
	},
});
