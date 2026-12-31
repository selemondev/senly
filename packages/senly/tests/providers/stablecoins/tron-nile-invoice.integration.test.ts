import { randomBytes } from "node:crypto";

import {
	type CheckoutTransport,
	createHttpCheckoutTransport,
	type StablecoinAttemptView,
	type StablecoinNetworkOption,
} from "@senly/billing-core";
import {
	type TronContractParameter,
	type TronLinkProvider,
	tronWallets,
} from "@senly/billing-core/wallets/tron";
import { TRON_NETWORKS } from "@senly/provider/stablecoins";
import { STABLECOIN_CATALOG } from "@senly/provider/stablecoins/catalog";
import { tronAddressBody, TRON_PROVIDER_ID, tron } from "@senly/provider/tron";
import { CollectionMethod, Currency } from "@senly/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as z from "zod";

import { stripPrefix } from "@/core/db/utils";
import { describeProviders } from "@/core/providers/catalog";
import type { JsonValue } from "@/core/utils/metadata";
import type { TestClockApp } from "@/test-support/test-clock-harness";
import {
	BASE_URL,
	createTestClockApp,
	testClockUnavailable,
} from "@/test-support/test-clock-harness";
import { NILE_RECORDED } from "@/test-support/tron/recorded-http";
import {
	startTronSimulator,
	type TronSimulator,
} from "@/test-support/tron/simulator";

const skip = testClockUnavailable();

const NILE = TRON_NETWORKS.find((network) => network.slug === "tron_nile")!;
const NILE_USDT = NILE.assets.find((asset) => asset.symbol === "USDT")!;
const MERCHANT = NILE_RECORDED.merchant;
const PAYER = NILE_RECORDED.tokensOnlyAccount;
const TRANSFER_TOPIC =
	"ddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
const BLOCK_MS = 3_000;
const PROBE_DEPTH = 128n;
const PRO_PLAN_USD_CENTS = 1_035;
const TRONLINK_ID = "org.tronlink.www";
const SIGNATURE = "tronlink-simulated-signature";

type ChainTransfer = {
	readonly txId: string;
	readonly from: string;
	readonly amount: bigint;
};

interface NileChain {
	mine(blocks: number, transfer?: ChainTransfer): void;
}

const word = (address: string) => tronAddressBody(address).padStart(64, "0");

const historyPath = (min: number, max: number | null, limit: number) => {
	const query = new URLSearchParams({
		only_to: "true",
		contract_address: NILE_USDT.canonicalAddress,
		min_timestamp: min.toString(),
		order_by: "block_timestamp,asc",
		limit: limit.toString(),
	});
	if (max !== null) query.set("max_timestamp", max.toString());
	return `/v1/accounts/${MERCHANT}/transactions/trc20?${query.toString()}`;
};

const nileChain = (simulator: TronSimulator): NileChain => {
	const times = new Map<bigint, number>();
	const mined: { readonly txId: string; readonly time: number }[] = [];
	let head = 73_200_000n;

	const block = (number: bigint) => ({
		blockID: `${number.toString(16).padStart(16, "0")}${"c0de".repeat(12)}`,
		block_header: {
			raw_data: { number: Number(number), timestamp: times.get(number)! },
		},
	});

	const scriptBlock = (number: bigint, time: number) => {
		times.set(number, time);
		simulator.script({
			method: "POST",
			path: "/walletsolidity/getblock",
			body: { id_or_num: number.toString(), detail: false },
			status: 200,
			response: block(number),
		});
	};

	const scriptHead = () => {
		for (const path of ["/walletsolidity/getblock", "/wallet/getblock"]) {
			simulator.script({
				method: "POST",
				path,
				body: { detail: false },
				status: 200,
				response: block(head),
			});
		}
		const headTime = times.get(head)!;
		const probe = head - PROBE_DEPTH;
		scriptBlock(probe, headTime - Number(PROBE_DEPTH) * BLOCK_MS);
		simulator.script({
			method: "GET",
			path: historyPath(times.get(probe)!, null, 1),
			body: null,
			status: 200,
			response: { success: true, data: [], meta: { page_size: 0 } },
		});
		simulator.script({
			method: "GET",
			path: `/v1/contracts/${NILE_USDT.canonicalAddress}/events?${new URLSearchParams(
				{
					event_name: "Transfer",
					min_timestamp: headTime.toString(),
					order_by: "block_timestamp,asc",
					limit: "1",
				},
			).toString()}`,
			body: null,
			status: 200,
			response: { success: true, data: [{ block_timestamp: headTime }] },
		});
		const chain = [...times.keys()].filter((number) => number >= 73_200_000n);
		for (const from of chain) {
			for (const to of chain) {
				if (to <= from) continue;
				const min = times.get(from)! + 1;
				const max = times.get(to)!;
				const data = mined.flatMap((entry) =>
					entry.time >= min && entry.time <= max
						? [
								{
									transaction_id: entry.txId,
									block_timestamp: entry.time,
									type: "Transfer",
								},
							]
						: [],
				);
				simulator.script({
					method: "GET",
					path: historyPath(min, max, 200),
					body: null,
					status: 200,
					response: { success: true, data, meta: { page_size: data.length } },
				});
			}
		}
	};

	const include = (number: bigint, time: number, transfer: ChainTransfer) => {
		mined.push({ txId: transfer.txId, time });
		simulator.script({
			method: "POST",
			path: "/walletsolidity/gettransactioninfobyid",
			body: { value: transfer.txId },
			status: 200,
			response: {
				id: transfer.txId,
				blockNumber: Number(number),
				blockTimeStamp: time,
				contract_address: `41${tronAddressBody(NILE_USDT.canonicalAddress)}`,
				receipt: { result: "SUCCESS" },
				result: "SUCCESS",
				log: [
					{
						address: tronAddressBody(NILE_USDT.canonicalAddress),
						topics: [TRANSFER_TOPIC, word(transfer.from), word(MERCHANT)],
						data: transfer.amount.toString(16).padStart(64, "0"),
					},
				],
			},
		});
	};

	const mine = (blocks: number, transfer?: ChainTransfer) => {
		const start = Math.max(
			times.get(head) ?? 0,
			Date.now() - blocks * BLOCK_MS,
		);
		for (let index = 1; index <= blocks; index += 1) {
			const number = head + BigInt(index);
			const time = start + index * BLOCK_MS;
			scriptBlock(number, time);
			if (index === 1 && transfer !== undefined) {
				include(number, time, transfer);
			}
		}
		head += BigInt(blocks);
		scriptHead();
	};

	scriptBlock(head, Date.now());
	scriptHead();
	return { mine };
};

const nodeAnswer = async (
	simulator: TronSimulator,
	path: string,
	body: JsonValue,
) => {
	const response = await fetch(`${simulator.sources[0]!.url}${path}`, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify(body),
	});
	if (!response.ok) throw new Error(`simulator answered ${response.status}`);
	return z.json().parse(await response.json());
};

const blockAnswer = z.object({ blockID: z.string() });
const triggerAnswer = z.object({
	result: z.object({ result: z.boolean() }),
	transaction: z.object({ txID: z.string() }),
});
const broadcastAnswer = z.object({ result: z.boolean(), txid: z.string() });

const triggerBody = (
	contract: string,
	selector: string,
	feeLimit: number,
	parameters: readonly TronContractParameter[],
	issuer: string,
) => ({
	owner_address: issuer,
	contract_address: contract,
	function_selector: selector,
	parameter: parameters.map((entry) => entry.value).join(","),
	fee_limit: feeLimit,
	visible: true,
});

const simulatedTronLink = (
	simulator: TronSimulator,
	onBroadcast: (transfer: ChainTransfer) => void,
): TronLinkProvider => {
	let built: { readonly txId: string; readonly amount: bigint } | null = null;
	return {
		isTronLink: true,
		tronWeb: {
			trx: {
				getBlockByNumber: async (number) =>
					blockAnswer.parse(
						await nodeAnswer(simulator, "/wallet/getblock", {
							id_or_num: String(number),
							detail: false,
						}),
					),
				sign: async (transaction) => ({
					...transaction,
					signature: [SIGNATURE],
				}),
				sendRawTransaction: async (transaction) => {
					const answer = broadcastAnswer.parse(
						await nodeAnswer(simulator, "/wallet/broadcasttransaction", {
							txID: transaction.txID,
							signature: (transaction.signature ?? []).join(","),
						}),
					);
					if (answer.result && built?.txId === answer.txid) {
						onBroadcast({
							txId: answer.txid,
							from: PAYER,
							amount: built.amount,
						});
					}
					return answer;
				},
			},
			transactionBuilder: {
				triggerSmartContract: async (
					contract,
					selector,
					{ feeLimit },
					parameters,
					issuer,
				) => {
					const answer = triggerAnswer.parse(
						await nodeAnswer(
							simulator,
							"/wallet/triggersmartcontract",
							triggerBody(contract, selector, feeLimit, parameters, issuer),
						),
					);
					built = {
						txId: answer.transaction.txID,
						amount: BigInt(parameters[1]?.value ?? "0"),
					};
					return answer;
				},
			},
		},
		request: async (request) =>
			request.method === "eth_requestAccounts" ? [PAYER] : null,
		on: () => {},
		removeListener: () => {},
	};
};

const UNSET: Record<string, undefined> = Object.fromEntries(
	describeProviders(STABLECOIN_CATALOG)
		.flatMap((provider) =>
			provider.networks.flatMap((network) => network.variables),
		)
		.filter((name) => name.startsWith("SENLY_"))
		.map((name) => [name, undefined]),
);

describe.skipIf(skip !== null)(
	"USD 10.35 invoice paid in test USDT on tron_nile against the Tron simulator",
	() => {
		let simulator: TronSimulator;
		let chain: NileChain;
		let app: TestClockApp;

		const created = async <T extends { id: string }>(
			path: string,
			body: JsonValue,
		): Promise<T> => {
			const res = await app.request<T>("POST", path, body);
			expect([200, 201], `${path}: ${JSON.stringify(res.json)}`).toContain(
				res.status,
			);
			return res.json;
		};

		const openInvoice = async () => {
			const customer = await created<{ id: string }>("/customers", {
				email: `tron.${crypto.randomUUID().slice(0, 8)}@example.co.ke`,
				first_name: "Amina",
				last_name: "Odhiambo",
			});
			const invoice = await created<{ id: string }>("/invoices", {
				customer_id: customer.id,
				currency: Currency.USD,
				collection_method: CollectionMethod.SEND_INVOICE,
				days_until_due: 7,
			});
			await created("/invoice_line_items", {
				invoice_id: invoice.id,
				description: "Pro plan, first month with SAVE10",
				unit_amount: PRO_PLAN_USD_CENTS,
				currency: Currency.USD,
			});
			await created(`/invoices/${invoice.id}/finalize`, {});
			const { rows } = await app.database.pool.query<{ payment_token: string }>(
				"select payment_token from invoices where id = $1",
				[stripPrefix(invoice.id)],
			);
			const token = rows[0]!.payment_token;
			const transport = createHttpCheckoutTransport({
				apiURL: `${BASE_URL}/api/billing`,
				token,
				kind: "pay",
				fetch: (url, init) => app.senly.handler(new Request(url, init)),
			});
			return { invoiceId: invoice.id, transport };
		};

		const nileOption = async (
			transport: CheckoutTransport,
		): Promise<StablecoinNetworkOption> => {
			const options = await transport.paymentOptions(
				new AbortController().signal,
			);
			const stablecoin = options.options.find(
				(option) => option.type === "stablecoin",
			);
			if (stablecoin?.type !== "stablecoin") throw new Error("no stablecoin");
			expect(stablecoin.currency).toBe(Currency.USD);
			const network = stablecoin.networks.find(
				(candidate) => candidate.id === NILE.id,
			);
			expect(network).toMatchObject({
				family: "tron",
				chainId: NILE.id,
				assets: [{ symbol: "USDT", assetId: NILE_USDT.id, decimals: 6 }],
			});
			return network!;
		};

		const reserve = async (
			transport: CheckoutTransport,
			channel: "manual" | "wallet",
		): Promise<StablecoinAttemptView> => {
			const paid = await transport.pay(
				{
					selection: {
						type: "stablecoin",
						network: NILE.id,
						asset: "USDT",
						channel,
					},
					idempotencyKey: crypto.randomUUID(),
				},
				new AbortController().signal,
			);
			if (paid.nextAction.type !== "send_transfer") {
				throw new Error(`unexpected next action ${paid.nextAction.type}`);
			}
			const { attempt } = paid.nextAction;
			expect(attempt).toMatchObject({
				network: NILE.id,
				asset: "USDT",
				decimals: 6,
				address: MERCHANT,
				stage: "awaiting_transfer",
			});
			expect(BigInt(attempt.amount) / 10_000n).toBe(1_035n);
			return attempt;
		};

		const settled = async (
			transport: CheckoutTransport,
			invoiceId: string,
			attempt: StablecoinAttemptView,
			txId: string,
		) => {
			const attempts = await app.waitFor(
				async () =>
					(
						await app.database.pool.query<{
							status: string;
							provider: string;
							receipt_id: string | null;
						}>(
							"select status, provider, receipt_id from payment_attempts where id = $1",
							[stripPrefix(attempt.id)],
						)
					).rows,
				(rows) => rows[0]?.status === "SUCCEEDED",
				90_000,
			);
			expect(attempts).toEqual([
				expect.objectContaining({ provider: TRON_PROVIDER_ID }),
			]);
			expect(
				await transport.attempt(new AbortController().signal),
			).toMatchObject({
				id: attempt.id,
				stage: "succeeded",
				remaining: "0",
				txId,
			});
			const receipts = await app.database.pool.query<{
				id: string;
				status: string;
				amount: number;
				currency: string;
				asset_amount: string;
			}>(
				`select id, status, amount::int as amount, currency, asset_amount::text as asset_amount
				   from payment_receipts
				  where provider = $1 and provider_transaction_id = $2`,
				[TRON_PROVIDER_ID, `${txId}:0`],
			);
			expect(receipts.rows).toEqual([
				{
					id: attempts[0]!.receipt_id,
					status: "SETTLED",
					amount: PRO_PLAN_USD_CENTS,
					currency: Currency.USD,
					asset_amount: attempt.amount,
				},
			]);
			await app.waitFor(
				async () =>
					(
						await app.database.pool.query<{ status: string }>(
							"select status from invoices where id = $1",
							[stripPrefix(invoiceId)],
						)
					).rows,
				(rows) => rows[0]?.status === "PAID",
				30_000,
			);
			const invoice = await app.request<{
				status: string;
				amount_paid: number;
				amount_remaining: number;
			}>("GET", `/invoices/${invoiceId}`);
			expect(invoice.json).toMatchObject({
				status: "PAID",
				amount_paid: PRO_PLAN_USD_CENTS,
				amount_remaining: 0,
			});
			expect(await app.ledgerBalanced()).toBe(true);
		};

		beforeAll(async () => {
			simulator = await startTronSimulator({ sources: 1 });
			chain = nileChain(simulator);
			const source = simulator.sources[0]!;
			app = await createTestClockApp({
				providers: { tron: tron() },
				env: {
					...UNSET,
					SENLY_TRON_NILE_ADDRESS: MERCHANT,
					SENLY_TRON_NILE_API_URL: source.url,
					SENLY_TRON_NILE_API_KEY: source.apiKey ?? undefined,
				},
			});
			expect(app.context.paymentRegistry.ids()).toContain(TRON_PROVIDER_ID);
			await app.waitFor(
				async () => ({
					cursors: (
						await app.database.pool.query<{ position_token: string }>(
							"select position_token from provider_watch_cursors where provider = $1",
							[TRON_PROVIDER_ID],
						)
					).rows,
					health: (
						await app.database.pool.query<{
							status: string;
							code: string | null;
						}>(
							"select status, code from provider_network_health where provider = $1",
							[TRON_PROVIDER_ID],
						)
					).rows,
					unmatched: simulator.unmatched.slice(-3),
				}),
				({ cursors, health }) =>
					cursors.length === 1 &&
					health.length === 1 &&
					health[0]!.status === "healthy",
				60_000,
			);
		}, 120_000);

		afterAll(async () => {
			await app?.teardown();
			await simulator?.stop();
		}, 120_000);

		it("settles a manual transfer of the exact amount found by the observe and scan jobs", async () => {
			const { invoiceId, transport } = await openInvoice();
			await nileOption(transport);
			const attempt = await reserve(transport, "manual");
			const txId = randomBytes(32).toString("hex");

			chain.mine(3, { txId, from: PAYER, amount: BigInt(attempt.amount) });

			await settled(transport, invoiceId, attempt, txId);
		}, 180_000);

		it("settles a TronLink transfer broadcast to the simulator and reported by Checkout", async () => {
			const { invoiceId, transport } = await openInvoice();
			const network = await nileOption(transport);
			const attempt = await reserve(transport, "wallet");
			const txId = randomBytes(32).toString("hex");
			const asset = network.assets.find((entry) => entry.symbol === "USDT")!;
			const trigger = triggerBody(
				NILE_USDT.canonicalAddress,
				"transfer(address,uint256)",
				100_000_000,
				[
					{ type: "address", value: MERCHANT },
					{ type: "uint256", value: attempt.remaining },
				],
				PAYER,
			);
			simulator.script({
				method: "POST",
				path: "/wallet/triggersmartcontract",
				body: trigger,
				status: 200,
				response: { result: { result: true }, transaction: { txID: txId } },
			});
			simulator.script({
				method: "POST",
				path: "/wallet/broadcasttransaction",
				body: { txID: txId, signature: SIGNATURE },
				status: 200,
				response: { result: true, txid: txId },
			});
			const provider = simulatedTronLink(simulator, (transfer) =>
				chain.mine(3, transfer),
			);
			const announce = () =>
				globalThis.dispatchEvent(
					new CustomEvent("TIP6963:announceProvider", {
						detail: Object.freeze({
							info: {
								uuid: "tronlink-e2e",
								name: "TronLink",
								icon: "data:image/png;base64,iVBORw0KGgo=",
								rdns: TRONLINK_ID,
							},
							provider,
						}),
					}),
				);
			globalThis.addEventListener("TIP6963:requestProvider", announce);
			try {
				const client = tronWallets();
				const signal = new AbortController().signal;
				const found: string[] = [];
				client.connector.discover((wallets) => {
					found.splice(0, found.length, ...wallets.map((entry) => entry.id));
				})();
				expect(found).toEqual(["injected-1"]);
				const walletNetwork = {
					id: network.id,
					chainId: network.chainId,
					name: network.name,
				};
				const session = await client.connector.connect(
					{
						walletId: "injected-1",
						network: walletNetwork,
						walletConnectProjectId: null,
					},
					signal,
				);
				expect(session).toEqual({
					walletId: "injected-1",
					account: PAYER,
					chainId: NILE.id,
				});
				await client.connector.ensureNetwork(
					{ session, network: walletNetwork },
					signal,
				);
				const sent = await client.connector.send(
					{
						session,
						network: walletNetwork,
						assetId: asset.assetId,
						to: attempt.address,
						amount: attempt.remaining,
						decimals: attempt.decimals,
						paymentUri: attempt.paymentUri,
					},
					signal,
				);
				expect(sent).toEqual({ txId });
				await transport.reportTransaction(
					{ attemptId: attempt.id, txId: sent.txId },
					signal,
				);
			} finally {
				globalThis.removeEventListener("TIP6963:requestProvider", announce);
			}

			await settled(transport, invoiceId, attempt, txId);
			expect(simulator.unmatched.filter((key) => key.includes(txId))).toEqual(
				[],
			);
		}, 180_000);
	},
);
