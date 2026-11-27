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

interface TransferRequestBody {
	network: string;
	account: string;
	amount: number;
	payer: string;
	asset?: string;
	attempt?: string;
}

interface TransferResult {
	network: string;
	trans_id: string;
	accepted: boolean;
	provider_code: string;
	matched: boolean;
	invoice_id: string | null;
}

export default defineCommand({
	name: "pay",
	summary: "Simulate an inbound payment transfer on a test clock",
	args: clockArg,
	options: {
		...clockOptions,
		network: {
			type: "string",
			hint: "<NETWORK>",
			required: true,
			summary: "Set the payment network, such as mpesa or base-sepolia",
		},
		asset: {
			type: "string",
			hint: "<ASSET>",
			summary:
				"Set the asset symbol or ID when the network supports more than one",
		},
		amount: {
			type: "string",
			hint: "<AMOUNT>",
			required: true,
			summary: "Set the amount, in the currency's minor unit",
		},
		reference: {
			type: "string",
			hint: "<VALUE>",
			required: true,
			summary:
				"Set the payment reference or account number, usually an invoice number",
		},
		payer: {
			type: "string",
			hint: "<PAYER>",
			required: true,
			summary:
				"Set the payer identifier, such as a phone number or wallet address",
		},
		attempt: {
			type: "string",
			hint: "<ATTEMPT>",
			summary: "Attach this simulated transfer to a payment attempt ID",
		},
	},
	examples: [
		"npx @senly/cli clocks pay clock_1 --network mpesa --reference INV-0001 --amount 2500 --payer +254708000001",
		"npx @senly/cli clocks pay clock_1 --network base-sepolia --asset USDC --reference INV-0001 --amount 1500 --payer 0x1111111111111111111111111111111111111111",
	],
	context: ["billing-file", "app"],
	result: t.object({
		payment: t.object({
			network: t.string("Payment network"),
			trans_id: t.string("Simulated transaction ID"),
			accepted: t.boolean("Whether validation accepted the transfer"),
			provider_code: t.string(),
			matched: t.boolean("Whether an invoice matched the reference"),
			invoice_id: t.nullable(t.string()),
		}),
		outcome: t.enum(["accepted", "rejected"]),
	}),
	run: async (ctx) => {
		const { args, options, output } = ctx;
		const payWith = (amount: string): string => {
			const parts = [
				"clocks",
				"pay",
				args.clock,
				"--network",
				options.network,
				"--reference",
				options.reference,
				"--amount",
				amount,
				"--payer",
				options.payer,
			];
			if (options.asset !== undefined) parts.push("--asset", options.asset);
			if (options.attempt !== undefined)
				parts.push("--attempt", options.attempt);
			return cli(...parts);
		};
		const rerun = payWith(options.amount);
		const amount = Number(options.amount);
		if (!Number.isSafeInteger(amount) || amount < 1) {
			throw new CliError({
				reason: "invalid_amount",
				message: `Can't use --amount ${options.amount}.`,
				rows: [
					["Expected", "a whole number above 0, in the currency's minor unit"],
				],
				fix: { text: "Pay 100 with:", command: payWith("100") },
				data: { option: "amount", value: options.amount },
			});
		}
		const app = await connect(ctx, rerun);
		const body: TransferRequestBody = {
			network: options.network,
			account: options.reference,
			amount,
			payer: options.payer,
		};
		if (options.asset !== undefined) body.asset = options.asset;
		if (options.attempt !== undefined) body.attempt = options.attempt;

		const result = await working(
			output,
			`Simulating transfer of ${amount} on ${options.network} for ${options.reference}…`,
			() =>
				clockRequest<TransferResult>(
					app,
					clockPath(args.clock, "transfers"),
					{
						method: "POST",
						body,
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
						: "no invoice matched the reference; recorded as unmatched",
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
							message: `Validation rejected the transfer with provider code ${result.provider_code}. No confirmation was sent.`,
						},
					],
		};
	},
});
