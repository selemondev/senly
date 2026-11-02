import { defineCommand } from "citty";

import { withSpinner } from "../../core/dev-app";
import { CliError, EXIT } from "../../core/errors";
import { createOutput } from "../../core/output";
import { cli } from "../../core/runner";
import { clockArgs, clockPath, clockRequest, connect, idArg } from "./app";

interface PaybillResult {
	trans_id: string;
	accepted: boolean;
	result_code: string;
	matched: boolean;
	invoice_id: string | null;
}

export default defineCommand({
	meta: {
		name: "paybill",
		description:
			"Simulate a customer paying to the configured paybill on the clock",
	},
	args: {
		...clockArgs,
		id: idArg,
		account: {
			type: "string",
			description:
				"The account number the customer types, usually an invoice number",
			valueHint: "account",
			required: true,
		},
		amount: {
			type: "string",
			description: "The amount, in the currency's minor unit",
			valueHint: "amount",
			required: true,
		},
		phone: {
			type: "string",
			description: "The paying phone number",
			valueHint: "2547XXXXXXXX",
			required: true,
		},
	},
	run: async ({ args }) => {
		const output = createOutput({ json: args.json });
		const rerun = cli(
			"clock",
			"paybill",
			args.id,
			"--account",
			args.account,
			"--amount",
			args.amount,
			"--phone",
			args.phone,
		);
		const amount = Number(args.amount);
		if (!Number.isSafeInteger(amount) || amount < 1) {
			throw new CliError({
				code: "INVALID_AMOUNT",
				message: `Can't use --amount ${args.amount}`,
				why: "--amount takes a whole number above 0, in the currency's minor unit.",
				fix: cli(
					"clock",
					"paybill",
					args.id,
					"--account",
					args.account,
					"--amount",
					"100",
					"--phone",
					args.phone,
				),
				exit: EXIT.usage,
			});
		}
		output.intro("Simulate a paybill payment");
		const app = await connect(args, rerun);
		const result = await withSpinner(
			output,
			`Paying ${amount} to account ${args.account}`,
			() =>
				clockRequest<PaybillResult>(
					app,
					clockPath(args.id, "paybill"),
					{
						method: "POST",
						body: { account: args.account, amount, phone: args.phone },
					},
					{ test_clock_id: args.id },
				),
			(paid) => `Sent transaction ${paid.trans_id}`,
		);
		output.outro(
			!result.accepted
				? `Validation rejected the payment (result code ${result.result_code}), so no confirmation was sent`
				: result.matched
					? `Matched invoice ${result.invoice_id ?? ""}`
					: "No invoice matched the account, so the payment was recorded as unmatched",
		);
		output.result(result);
	},
});
