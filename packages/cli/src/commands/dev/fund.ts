import { CliError } from "../../core/errors";
import { cli } from "../../core/runner";
import { defineCommand } from "../../framework/command";
import { t } from "../../framework/schema";
import { mintTestUsdc, resolveLocalRpcUrl, type RpcFetcher } from "./rpc";
import {
	ANVIL_BUYER_ACCOUNTS,
	DEFAULT_FUND_USDC_BASE_UNITS,
	EVM_LOCAL_USDC_ADDRESS,
	formatUsdcBaseUnits,
	isEvmAddress,
	parseBaseUnits,
	parseUsdcAmountToBaseUnits,
} from "./test-usdc";

export interface DevFundDeps {
	readonly fetchFn?: RpcFetcher;
}

export const runDevFund = async (
	input: {
		readonly cwd: string;
		readonly address: string;
		readonly amount?: string;
		readonly amountBaseUnits?: string;
		readonly rpcUrl?: string;
		readonly signal?: AbortSignal;
	},
	deps: DevFundDeps = {},
): Promise<{
	readonly address: string;
	readonly token: string;
	readonly amountBaseUnits: string;
	readonly amountFormatted: string;
	readonly balanceBaseUnits: string;
	readonly balanceFormatted: string;
	readonly txHash: string;
	readonly rpcUrl: string;
}> => {
	const address = input.address.trim();
	if (!isEvmAddress(address)) {
		throw new CliError({
			reason: "invalid_arguments",
			message: `Can't fund ${address}. It isn't a valid 0x EVM address.`,
			rows: [["Expected", "a 42-character 0x-prefixed hex address"]],
			fix: {
				text: "Run:",
				command: cli("dev", "fund", ANVIL_BUYER_ACCOUNTS[0]),
			},
			data: { address },
		});
	}

	let amountBaseUnits = DEFAULT_FUND_USDC_BASE_UNITS;
	if (input.amountBaseUnits !== undefined) {
		const parsed = parseBaseUnits(input.amountBaseUnits);
		if (parsed === null) {
			throw new CliError({
				reason: "invalid_amount",
				message: `Can't use --amount-base-units ${input.amountBaseUnits}.`,
				rows: [["Expected", "a positive integer in 6-decimal base units"]],
				fix: {
					text: "Fund 1,000 USDC with:",
					command: cli(
						"dev",
						"fund",
						address,
						"--amount-base-units",
						"1000000000",
					),
				},
				data: { option: "amount-base-units", value: input.amountBaseUnits },
			});
		}
		amountBaseUnits = parsed;
	} else if (input.amount !== undefined) {
		const parsed = parseUsdcAmountToBaseUnits(input.amount);
		if (parsed === null) {
			throw new CliError({
				reason: "invalid_amount",
				message: `Can't use --amount ${input.amount}.`,
				rows: [
					[
						"Expected",
						"a positive USDC amount with up to 6 decimals, such as 1000 or 25.50",
					],
				],
				fix: {
					text: "Fund 1,000 USDC with:",
					command: cli("dev", "fund", address, "--amount", "1000"),
				},
				data: { option: "amount", value: input.amount },
			});
		}
		amountBaseUnits = parsed;
	}

	const rpcUrl = await resolveLocalRpcUrl(input.cwd, input.rpcUrl);
	const minted = await mintTestUsdc(
		rpcUrl,
		{
			to: address,
			amountBaseUnits,
			tokenAddress: EVM_LOCAL_USDC_ADDRESS,
		},
		{ fetchFn: deps.fetchFn, signal: input.signal },
	);

	return {
		address,
		token: EVM_LOCAL_USDC_ADDRESS,
		amountBaseUnits: amountBaseUnits.toString(),
		amountFormatted: formatUsdcBaseUnits(amountBaseUnits),
		balanceBaseUnits: minted.balanceBaseUnits.toString(),
		balanceFormatted: formatUsdcBaseUnits(minted.balanceBaseUnits),
		txHash: minted.txHash,
		rpcUrl,
	};
};

export default defineCommand({
	name: "fund",
	summary: "Mint local test USDC to an EVM address",
	args: {
		address: {
			summary: "Recipient EVM address (0x...)",
			required: true,
		},
	},
	options: {
		amount: {
			type: "string",
			hint: "<USDC>",
			summary: "USDC amount to mint (default 1000)",
		},
		"amount-base-units": {
			type: "string",
			hint: "<UNITS>",
			summary: "Exact base-unit integer to mint (overrides --amount)",
		},
		"rpc-url": {
			type: "string",
			hint: "<URL>",
			summary:
				"Local EVM RPC URL (default SENLY_EVM_LOCAL_RPC_URLS or http://127.0.0.1:8545)",
		},
	},
	examples: [
		"npx @senly/cli dev fund 0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266",
		"npx @senly/cli dev fund 0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266 --amount 250",
	],
	result: t.object({
		address: t.string("Funded EVM address"),
		token: t.string("Local test USDC contract address"),
		amountBaseUnits: t.string("Minted amount in base units"),
		amountFormatted: t.string("Minted amount in USDC"),
		balanceBaseUnits: t.string("New balance in base units"),
		balanceFormatted: t.string("New balance in USDC"),
		txHash: t.string("Transaction hash"),
		rpcUrl: t.string("Local EVM RPC URL"),
	}),
	run: async ({ args, options, cwd, output, signal }) => {
		const funded = await runDevFund({
			cwd,
			address: args.address,
			amount: options.amount,
			amountBaseUnits: options["amount-base-units"],
			rpcUrl: options["rpc-url"],
			signal,
		});
		output.receipt(
			"Minted",
			`${funded.amountFormatted} USDC to ${funded.address}`,
		);
		output.rows([
			["Transaction", funded.txHash],
			["Balance", `${funded.balanceFormatted} USDC`],
		]);
		return {
			json: { ...funded },
			text: funded.txHash,
		};
	},
});
