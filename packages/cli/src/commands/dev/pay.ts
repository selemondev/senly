import {
	SOLANA_LOCAL_NETWORK_ID,
	SOLANA_LOCAL_USDC_MINT,
} from "@senly/core/dev-chains";

import { discoverConfig } from "../../core/config";
import {
	apiErrorMessage,
	callApp,
	type DevApp,
	readJson,
	resolveDevApp,
} from "../../core/dev-app";
import { CliError } from "../../core/errors";
import { readProjectEnv } from "../../core/project";
import { plain } from "../../core/redact";
import { cli } from "../../core/runner";
import { defineCommand } from "../../framework/command";
import { t } from "../../framework/schema";
import {
	resolveLocalRpcUrl,
	type RpcFetcher,
	sendTestUsdcTransfer,
} from "./rpc";
import {
	isSolanaAddress,
	resolveSolanaRpcUrl,
	sendSolanaTestUsdcTransfer,
} from "./solana";
import { buyerSecretFor, SOLANA_LOCAL_BUYERS } from "./solana-accounts";
import {
	ANVIL_BUYER_ACCOUNTS,
	EVM_LOCAL_NETWORK_ID,
	EVM_LOCAL_USDC_ADDRESS,
	formatUsdcBaseUnits,
	isEvmAddress,
	parseBaseUnits,
} from "./test-usdc";

interface AttemptNextAction {
	type?: string;
	network?: string;
	asset_id?: string;
	recipient?: string;
	amount?: string;
	reference?: string | null;
}

interface AttemptSummary {
	id?: string;
	network?: string;
	flow?: string;
	status?: string;
	asset_id?: string;
	asset_symbol?: string;
	asset_amount?: string;
	next_action?: AttemptNextAction | null;
}

interface PaymentIntentSummary {
	id?: string;
	latest_attempt?: AttemptSummary | null;
	attempts?: readonly AttemptSummary[];
}

interface PaymentIntentPage {
	data?: readonly PaymentIntentSummary[];
	has_more?: boolean;
}

const isLocalHost = (rawUrl: string): boolean => {
	const host = new URL(rawUrl).hostname;
	return (
		host === "localhost" ||
		host.endsWith(".localhost") ||
		host === "[::1]" ||
		/^127(\.\d{1,3}){3}$/.test(host)
	);
};

const parseTokenFromAssetId = (assetId: string | undefined): string => {
	if (!assetId) return EVM_LOCAL_USDC_ADDRESS;
	const match = /\/erc20:(0x[0-9a-fA-F]{40})$/.exec(assetId);
	return match?.[1] ?? EVM_LOCAL_USDC_ADDRESS;
};

const resolveAppForDevPay = async (input: {
	readonly cwd: string;
	readonly config?: string;
	readonly url?: string;
	readonly rerun: string;
}): Promise<DevApp> => {
	try {
		const loaded = await discoverConfig({
			cwd: input.cwd,
			config: input.config,
		});
		return resolveDevApp(loaded, { url: input.url, rerun: input.rerun });
	} catch (error) {
		if (
			!(error instanceof CliError) ||
			error.reason !== "config_not_found" ||
			input.url === undefined
		) {
			throw error;
		}
		let parsed: URL;
		try {
			parsed = new URL(input.url);
		} catch {
			throw new CliError({
				reason: "invalid_url",
				message: `Can't use ${input.url} as the app URL.`,
				rows: [
					["Expected", "a protocol and host, such as http://localhost:3000"],
				],
				data: { url: input.url },
			});
		}
		const projectEnv = await readProjectEnv(input.cwd);
		const secret =
			process.env.SENLY_WEBHOOK_SECRET ||
			projectEnv.values.SENLY_WEBHOOK_SECRET ||
			undefined;
		const apiURL =
			parsed.pathname === "/"
				? `${parsed.origin}/api/billing`
				: `${parsed.origin}${parsed.pathname.replace(/\/+$/, "")}`;
		return {
			apiURL,
			origin: parsed.origin,
			secret,
			rerun: input.rerun,
		};
	}
};

const findAttemptFromApp = async (
	app: DevApp,
	attemptId: string,
	signal?: AbortSignal,
): Promise<AttemptSummary | null> => {
	let startingAfter: string | undefined;
	for (let page = 0; page < 20; page += 1) {
		const params = new URLSearchParams({ limit: "100", expand: "attempts" });
		if (startingAfter !== undefined)
			params.set("starting_after", startingAfter);
		const response = await callApp(
			app,
			`/payment_intents?${params.toString()}`,
			{
				method: "GET",
				signal,
			},
		);
		const body = await readJson(response);
		if (!response.ok) {
			throw new CliError({
				reason: "api_error",
				message: "Couldn't read payment attempts from the local app.",
				rows: [["App said", plain(apiErrorMessage(response, body))]],
				fix: {
					text: "Ensure the app runs with NODE_ENV=development and matching SENLY_WEBHOOK_SECRET, then run:",
					command: app.rerun,
				},
			});
		}
		// SAFETY: a 2xx response from GET /payment_intents returns a list payload with `data` and `has_more`.
		const pageBody = body as PaymentIntentPage;
		const intents = Array.isArray(pageBody?.data) ? pageBody.data : [];
		for (const intent of intents) {
			if (intent.latest_attempt?.id === attemptId) {
				return intent.latest_attempt;
			}
			if (Array.isArray(intent.attempts)) {
				const found = intent.attempts.find(
					(candidate: AttemptSummary) => candidate.id === attemptId,
				);
				if (found !== undefined) return found;
			}
		}
		if (pageBody?.has_more !== true || intents.length === 0) break;
		const lastId = intents.at(-1)?.id;
		if (!lastId) break;
		startingAfter = lastId;
	}
	return null;
};

export interface DevPayDeps {
	readonly fetchFn?: RpcFetcher;
}

export const runDevPay = async (
	input: {
		readonly cwd: string;
		readonly config?: string;
		readonly attemptId: string;
		readonly amountBaseUnits?: string;
		readonly from?: string;
		readonly url?: string;
		readonly rpcUrl?: string;
		readonly signal?: AbortSignal;
	},
	deps: DevPayDeps = {},
): Promise<{
	readonly attemptId: string;
	readonly network: string;
	readonly token: string;
	readonly from: string;
	readonly recipient: string;
	readonly amountBaseUnits: string;
	readonly amountFormatted: string;
	readonly txHash: string;
	readonly blockNumber: string;
	readonly rpcUrl: string;
}> => {
	const attemptId = input.attemptId.trim();
	const rerun = cli("dev", "pay", attemptId);
	if (!attemptId.startsWith("pat_")) {
		throw new CliError({
			reason: "invalid_arguments",
			message: `Can't pay ${attemptId}. Expected a payment attempt ID starting with pat_.`,
			rows: [["Expected", "pat_<id>"]],
			fix: {
				text: "Pass a payment attempt ID:",
				command: cli("dev", "pay", "pat_..."),
			},
			data: { attemptId },
		});
	}

	let overrideAmount: bigint | undefined;
	if (input.amountBaseUnits !== undefined) {
		const parsed = parseBaseUnits(input.amountBaseUnits);
		if (parsed === null) {
			throw new CliError({
				reason: "invalid_amount",
				message: `Can't use --amount-base-units ${input.amountBaseUnits}.`,
				rows: [
					["Expected", "a positive integer in base units, such as 7750000"],
				],
				fix: {
					text: "Pass an integer amount in base units:",
					command: cli(
						"dev",
						"pay",
						attemptId,
						"--amount-base-units",
						"7750000",
					),
				},
				data: { option: "amount-base-units", value: input.amountBaseUnits },
			});
		}
		overrideAmount = parsed;
	}

	const app = await resolveAppForDevPay({
		cwd: input.cwd,
		config: input.config,
		url: input.url,
		rerun,
	});
	if (!isLocalHost(app.apiURL)) {
		throw new CliError({
			reason: "app_not_local",
			message: `Can't run dev pay against ${app.origin}. It isn't on this machine.`,
			rows: [["Why", "dev pay only reads attempts from a local dev server"]],
			fix: { text: "Run:", command: `${rerun} --url http://localhost:3000` },
			data: { origin: app.origin },
		});
	}

	const attempt = await findAttemptFromApp(app, attemptId, input.signal);
	if (attempt === null) {
		throw new CliError({
			reason: "api_error",
			message: `Couldn't find payment attempt ${attemptId} on ${app.origin}.`,
			rows: [["Attempt", attemptId]],
			fix: {
				text: "Confirm the attempt exists on the local app, then run:",
				command: app.rerun,
			},
			data: { attemptId },
		});
	}

	const solana = attempt.network === SOLANA_LOCAL_NETWORK_ID;
	if (!solana && attempt.network !== EVM_LOCAL_NETWORK_ID) {
		throw new CliError({
			reason: "invalid_arguments",
			message: `Attempt ${attemptId} is on ${attempt.network ?? "unknown"}, not ${EVM_LOCAL_NETWORK_ID} or ${SOLANA_LOCAL_NETWORK_ID}.`,
			rows: [
				["Network", attempt.network ?? "unknown"],
				[
					"Expected",
					`${EVM_LOCAL_NETWORK_ID} (evm_local) or ${SOLANA_LOCAL_NETWORK_ID} (solana_local)`,
				],
			],
			fix: {
				text: "Create a payment attempt on Local EVM or Local Solana, then run:",
				command: app.rerun,
			},
			data: { attemptId, network: attempt.network ?? null },
		});
	}

	const nextAction = attempt.next_action;
	const recipient = nextAction?.recipient?.trim() ?? "";
	if (solana ? !isSolanaAddress(recipient) : !isEvmAddress(recipient)) {
		throw new CliError({
			reason: "api_error",
			message: `Attempt ${attemptId} has no send_transfer recipient address.`,
			data: { attemptId },
		});
	}

	const rawAmount = nextAction?.amount ?? attempt.asset_amount;
	const reservedAmount = rawAmount ? parseBaseUnits(rawAmount) : null;
	const amountBaseUnits = overrideAmount ?? reservedAmount;
	if (amountBaseUnits === null) {
		throw new CliError({
			reason: "api_error",
			message: `Attempt ${attemptId} has no valid reserved asset amount.`,
			data: { attemptId },
		});
	}

	if (solana) {
		const from = input.from?.trim() || SOLANA_LOCAL_BUYERS[0].address;
		const fromSecret = buyerSecretFor(from);
		if (fromSecret === null) {
			throw new CliError({
				reason: "invalid_arguments",
				message: `Can't use --from ${from}. It isn't one of the funded Local Solana buyers.`,
				rows: [
					[
						"Expected",
						SOLANA_LOCAL_BUYERS.map((buyer) => buyer.address).join(", "),
					],
				],
				data: { from },
			});
		}
		const rpcUrl = await resolveSolanaRpcUrl(input.cwd, input.rpcUrl);
		const sent = await sendSolanaTestUsdcTransfer(
			rpcUrl,
			{
				fromSecret,
				to: recipient,
				amountBaseUnits,
				reference: nextAction?.reference ?? null,
			},
			{ fetchFn: deps.fetchFn, signal: input.signal },
		);
		return {
			attemptId,
			network: SOLANA_LOCAL_NETWORK_ID,
			token: SOLANA_LOCAL_USDC_MINT,
			from,
			recipient,
			amountBaseUnits: amountBaseUnits.toString(),
			amountFormatted: formatUsdcBaseUnits(amountBaseUnits),
			txHash: sent.signature,
			blockNumber: sent.slot.toString(),
			rpcUrl,
		};
	}

	const from = input.from?.trim() || ANVIL_BUYER_ACCOUNTS[0];
	if (!isEvmAddress(from)) {
		throw new CliError({
			reason: "invalid_arguments",
			message: `Can't use --from ${from}. It isn't a valid 0x EVM address.`,
			rows: [["Expected", "a 42-character 0x-prefixed hex address"]],
			data: { from },
		});
	}

	const token = parseTokenFromAssetId(nextAction?.asset_id ?? attempt.asset_id);
	const rpcUrl = await resolveLocalRpcUrl(input.cwd, input.rpcUrl);
	const sent = await sendTestUsdcTransfer(
		rpcUrl,
		{
			tokenAddress: token,
			from,
			to: recipient,
			amountBaseUnits,
		},
		{ fetchFn: deps.fetchFn, signal: input.signal },
	);

	return {
		attemptId,
		network: EVM_LOCAL_NETWORK_ID,
		token,
		from,
		recipient,
		amountBaseUnits: amountBaseUnits.toString(),
		amountFormatted: formatUsdcBaseUnits(amountBaseUnits),
		txHash: sent.txHash,
		blockNumber: sent.blockNumber.toString(),
		rpcUrl,
	};
};

export default defineCommand({
	name: "pay",
	summary: "Send a local test USDC transfer for a payment attempt",
	args: {
		attempt: {
			summary: "Payment attempt ID (pat_...)",
			required: true,
		},
	},
	options: {
		"amount-base-units": {
			type: "string",
			hint: "<UNITS>",
			summary:
				"Send this exact base-unit amount instead of the attempt's reserved amount",
		},
		from: {
			type: "string",
			hint: "<ADDRESS>",
			summary: "Funded buyer address on anvil or the local Solana validator",
		},
		url: {
			type: "string",
			hint: "<URL>",
			summary:
				"Use this local app URL instead of baseURL from the billing file",
		},
		"rpc-url": {
			type: "string",
			hint: "<URL>",
			summary:
				"Local RPC URL (default SENLY_EVM_LOCAL_RPC_URLS or http://127.0.0.1:8545; on Local Solana SENLY_SOLANA_LOCAL_RPC_URLS or http://127.0.0.1:8899)",
		},
	},
	examples: [
		"npx @senly/cli dev pay pat_01923f3a-7c2e-7000-8000-000000000001",
		"npx @senly/cli dev pay pat_01923f3a-7c2e-7000-8000-000000000001 --amount-base-units 5000000",
	],
	context: ["billing-file", "app"],
	result: t.object({
		attemptId: t.string("Payment attempt ID"),
		network: t.string("Network ID"),
		token: t.string("Test USDC contract or mint address"),
		from: t.string("Sender buyer address"),
		recipient: t.string("Merchant receiving address"),
		amountBaseUnits: t.string("Transferred amount in base units"),
		amountFormatted: t.string("Transferred amount in USDC"),
		txHash: t.string("Transaction hash or signature"),
		blockNumber: t.string("Block number or slot of the transfer"),
		rpcUrl: t.string("Local RPC URL"),
	}),
	run: async ({ args, options, cwd, output, signal }) => {
		const paid = await runDevPay({
			cwd,
			config: options.config,
			attemptId: args.attempt,
			amountBaseUnits: options["amount-base-units"],
			from: options.from,
			url: options.url,
			rpcUrl: options["rpc-url"],
			signal,
		});
		output.receipt(
			"Sent",
			`${paid.amountFormatted} USDC to ${paid.recipient} for ${paid.attemptId}`,
		);
		output.rows([
			["Transaction", paid.txHash],
			["Block", paid.blockNumber],
		]);
		return {
			json: { ...paid },
			text: paid.txHash,
		};
	},
});
