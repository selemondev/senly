import { ProviderUnavailableError } from "@senly/errors";
import { describe, expect, it } from "vitest";

import type { TransferFact } from "@/core/payments/contract";
import { activate } from "@/core/providers/activation";
import {
	canonicalTronAddress,
	canonicalTronTransaction,
	createTronAdapter,
	createTronFamily,
	FAMILIES,
	STABLECOIN_PROVIDER_ERRORS,
	TRON_NETWORK_EVIDENCE,
	TRON_ZERO_ADDRESS,
	tronAddressBody,
	tronAddressFromBody,
	tronChainReference,
	tronMaxScanTransactions,
	tronNetworkVariables,
	tronSimulatedAccount,
	tronSources,
	validateTronNetwork,
} from "@/core/providers/stablecoins";
import type { Catalog, CatalogNetwork } from "@/core/providers/types";
import {
	createNileAdapter,
	createNileFamily,
	NILE_AFTER,
	NILE_FINAL_AMOUNT,
	NILE_BASE,
	NILE_FINAL_TX,
	NILE_ID,
	nileAsset,
	nileNetwork,
} from "@/test-support/tron/conformance";
import {
	NILE_RECORDED,
	type RecordedTronCall,
	SECRET_TRON_API_KEY,
} from "@/test-support/tron/recorded-http";

const signal = () => new AbortController().signal;
const MAINNET_USDT = "TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t";
const MAINNET_USDT_BODY = "a614f803b6fd780986a42c78ec9c7f77e6ded13c";

const OUT_OF_ENERGY_TX = "cd".repeat(32);
const outOfEnergy: readonly RecordedTronCall[] = [
	{
		method: "POST",
		path: "/walletsolidity/gettransactioninfobyid",
		body: { value: OUT_OF_ENERGY_TX },
		status: 200,
		response: {
			id: OUT_OF_ENERGY_TX,
			fee: 27_255_900,
			blockNumber: 73_105_795,
			blockTimeStamp: 1_795_861_809_000,
			contractResult: [""],
			contract_address: "41eca9bc828a3005b9a3b909f2cc5c2a54794de05f",
			receipt: {
				energy_fee: 27_255_900,
				energy_usage_total: 64_895,
				net_usage: 345,
				result: "OUT_OF_ENERGY",
			},
			result: "FAILED",
		},
	},
];

describe("Tron addresses and transaction ids", () => {
	it("adds tron to the closed FAMILIES tuple", () => {
		expect(FAMILIES).toEqual(["evm", "solana", "tron"]);
	});

	it("round-trips pinned base58check vectors", () => {
		expect(tronAddressBody(MAINNET_USDT)).toBe(MAINNET_USDT_BODY);
		expect(tronAddressFromBody(MAINNET_USDT_BODY)).toBe(MAINNET_USDT);
		expect(canonicalTronAddress(` ${MAINNET_USDT} `)).toBe(MAINNET_USDT);
		expect(TRON_ZERO_ADDRESS).toBe("T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb");
		expect(
			tronAddressFromBody("04263f295ce798c863f7012f314517483dfa469a"),
		).toBe(NILE_RECORDED.merchant);
	});

	it("refuses hex, wrong-checksum, wrong-prefix and other-chain addresses", () => {
		for (const value of [
			`41${MAINNET_USDT_BODY}`,
			`0x${MAINNET_USDT_BODY}`,
			MAINNET_USDT_BODY,
			`${MAINNET_USDT.slice(0, -1)}u`,
			MAINNET_USDT.toLowerCase(),
			"0x70997970C51812dc3A010C7d01b50e0d17dc79C8",
			"5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp",
			"1BoatSLRHtKNngkdXEeobR76b53LETtpyT",
			"",
		]) {
			expect(canonicalTronAddress(value)).toBeNull();
		}
	});

	it("strips 0x and lower-cases transaction ids", () => {
		const id = NILE_FINAL_TX;
		expect(canonicalTronTransaction(`0x${id.toUpperCase()}`)).toBe(id);
		expect(canonicalTronTransaction(id.toUpperCase())).toBe(id);
		expect(canonicalTronTransaction(id.slice(1))).toBeNull();
		expect(canonicalTronTransaction(`0x${id}00`)).toBeNull();
	});

	it("derives the chain reference from the genesis block id", () => {
		expect(
			tronChainReference(
				"00000000000000001ebf88508a03865c71d452e25f4d51194196a1d22b6653dc",
			),
		).toBe("728126428");
		expect(
			tronChainReference(
				"0000000000000000d698d4192c56cb6be724a558448e2684802de4d6cd8690dc",
			),
		).toBe("3448148188");
	});

	it("gives deterministic base58 simulated accounts", () => {
		const seed = new TextEncoder().encode("merchant");
		const account = tronSimulatedAccount(seed);
		expect(account).toBe(tronSimulatedAccount(seed));
		expect(account.startsWith("T")).toBe(true);
		expect(canonicalTronAddress(account)).toBe(account);
		expect(account).not.toBe(tronSimulatedAccount(new Uint8Array([1])));
	});
});

describe("Tron settings", () => {
	const hexAddress = `41${tronAddressBody(NILE_RECORDED.merchant)}`;

	it("reports a hex SENLY_TRON_ADDRESS as STABLECOIN_RECEIVING_ADDRESS_INVALID", () => {
		expect(
			validateTronNetwork(
				{ slug: "tron", api_url: "https://api.trongrid.io" },
				{ SENLY_TRON_ADDRESS: hexAddress },
			),
		).toEqual([
			expect.objectContaining({
				variable: "SENLY_TRON_ADDRESS",
				code: "STABLECOIN_RECEIVING_ADDRESS_INVALID",
			}),
		]);
	});

	it("takes the network out of service as invalid when SENLY_TRON_ADDRESS is hex", () => {
		const vars = tronNetworkVariables("tron");
		const network: CatalogNetwork = {
			id: "tron:728126428",
			slug: "tron",
			name: "Tron",
			flow: "PAYER_TRANSFER",
			assets: [{ symbol: "USDT", unit: "USD" }],
			assetSelection: true,
			unissuedAssetCode: "STABLECOIN_ASSET_NOT_ISSUED_ON_NETWORK",
			receivingAccountVariable: vars.address,
			canonicalAccount: canonicalTronAddress,
			explorerTxTemplate: null,
			mode: () => "live",
			required: {
				name: "collect",
				port: "collect",
				warnWhenUnset: false,
				requirements: [{ kind: "all", variables: [vars.address, vars.apiKey] }],
			},
			optional: [],
			validate: (env) =>
				validateTronNetwork(
					{ slug: "tron", api_url: "https://api.trongrid.io" },
					env,
				),
		};
		const catalog: Catalog = [
			{
				key: "tron",
				name: "Tron",
				adapterId: "TRON",
				browserTransports: [],
				variables: [
					{ name: vars.address, secret: false },
					{ name: vars.apiKey, secret: true },
				],
				peers: [],
				networks: [network],
			},
		];
		const reportFor = (address: string) =>
			activate({
				catalog,
				env: Object.freeze({
					NODE_ENV: "test",
					SENLY_TRON_ADDRESS: address,
					SENLY_TRON_API_KEY: SECRET_TRON_API_KEY,
				}),
				baseURL: null,
				storedMode: null,
				peers: {},
				pins: {},
			}).providers[0]?.networks[0];

		expect(reportFor(NILE_RECORDED.merchant)?.state).toBe("active");
		const inactive = reportFor(hexAddress);
		expect(inactive?.state).toBe("invalid");
		expect(inactive?.reasons).toContainEqual(
			expect.objectContaining({
				kind: "invalid_variable",
				code: "STABLECOIN_RECEIVING_ADDRESS_INVALID",
			}),
		);
	});

	it("refuses a verify URL equal to the API URL and builds one client per source", () => {
		const network = { slug: "tron", api_url: "https://api.trongrid.io" };
		expect(
			validateTronNetwork(network, {
				SENLY_TRON_VERIFY_URL: "https://api.trongrid.io",
			}),
		).toEqual([
			expect.objectContaining({ code: "STABLECOIN_RPC_URL_INVALID" }),
		]);
		expect(tronSources(network, { SENLY_TRON_API_KEY: "k" })).toEqual([
			{ url: "https://api.trongrid.io", apiKey: "k" },
		]);
		expect(
			tronSources(network, {
				SENLY_TRON_API_KEY: "k",
				SENLY_TRON_VERIFY_URL: "https://tron.example",
			}),
		).toEqual([
			{ url: "https://api.trongrid.io", apiKey: "k" },
			{ url: "https://tron.example", apiKey: null },
		]);
	});
});

describe("Tron family on recorded Nile responses", () => {
	it("scans solidified transfers to the recipient and pages through a capped window", async () => {
		const { family, replay } = createNileFamily({
			receivingAccount: NILE_RECORDED.tokensOnlyAccount,
		});
		const scanned = await family.scan(
			{
				network: NILE_ID,
				asset: nileAsset.id,
				recipient: NILE_RECORDED.tokensOnlyAccount,
				after: NILE_AFTER.toString(),
				upTo: "73105800",
				source: 0,
			},
			signal(),
		);
		expect(scanned.transfers.map((transfer) => transfer.amount)).toEqual([
			1_920_000n,
			590_000n,
		]);
		expect(scanned.next).toBe("73105800");
		expect(scanned.upToBlockId).toMatch(/^0+45b8188/);

		const { family: capped } = createNileFamily({ maxScanTransactions: 1 });
		const first = await capped.scan(
			{
				network: NILE_ID,
				asset: nileAsset.id,
				recipient: NILE_RECORDED.tokensOnlyAccount,
				after: NILE_AFTER.toString(),
				upTo: "73105800",
				source: 0,
			},
			signal(),
		);
		expect(first.transfers.map((transfer) => transfer.blockRef)).toEqual([
			73_105_761n,
		]);
		expect(first.nextHeight).toBe(73_105_761n);
		expect(replay.unmatched).toEqual([]);
	});

	it("moves no cursor while the history index has not reached the solidified end block", async () => {
		const probe = NILE_RECORDED.calls.find((call) =>
			call.path.includes("min_timestamp=1795862400000&order_by"),
		);
		if (probe === undefined) throw new Error("no recorded index probe");
		const head = BigInt(NILE_RECORDED.head);
		for (const response of [
			{ success: true, data: [] },
			{ success: true, data: [{ block_timestamp: 1_795_862_397_000 }] },
		]) {
			const { family } = createNileFamily({
				extra: [{ ...probe, response }],
			});
			await expect(
				family.scan(
					{
						network: NILE_ID,
						asset: nileAsset.id,
						recipient: NILE_RECORDED.merchant,
						after: NILE_AFTER.toString(),
						upTo: head.toString(),
						source: 0,
					},
					signal(),
				),
			).rejects.toBeInstanceOf(ProviderUnavailableError);
			const { adapter } = createNileAdapter({
				extra: [{ ...probe, response }],
			});
			await expect(
				adapter.observe!.scan(
					{
						stream: NILE_ID,
						after: { order: NILE_AFTER, token: NILE_AFTER.toString() },
						upTo: { order: head, token: head.toString() },
						pending: [],
						now: new Date(),
					},
					signal(),
				),
			).rejects.toBeInstanceOf(ProviderUnavailableError);
		}
	});

	it("sends the API key header only to the API source", async () => {
		const { family, replay } = createNileFamily();
		await family.finalHead({ network: NILE_ID, source: 0 }, signal());
		await family.finalHead({ network: NILE_ID, source: 1 }, signal());
		expect(replay.apiKeys).toEqual([SECRET_TRON_API_KEY, null]);
	});

	it("looks up final, pending and missing transactions", async () => {
		const { family } = createNileFamily();
		const final = await family.lookup(
			{ network: NILE_ID, txId: `0x${NILE_FINAL_TX.toUpperCase()}`, source: 0 },
			signal(),
		);
		expect(final).toMatchObject({
			status: "final",
			transfers: [
				{
					txId: NILE_FINAL_TX,
					eventIndex: 0,
					to: NILE_RECORDED.merchant,
					amount: NILE_FINAL_AMOUNT,
					blockRef: 73_105_795n,
				},
			],
		});
		const pending = await family.lookup(
			{ network: NILE_ID, txId: NILE_RECORDED.pendingTxId, source: 0 },
			signal(),
		);
		expect(pending.status).toBe("pending");
		expect(
			await family.lookup(
				{ network: NILE_ID, txId: "ab".repeat(32), source: 0 },
				signal(),
			),
		).toEqual({ status: "not_found" });
	});

	it("reports an out-of-energy transfer as reverted with no transfers", async () => {
		const { family } = createNileFamily({ extra: outOfEnergy });
		expect(
			await family.lookup(
				{ network: NILE_ID, txId: OUT_OF_ENERGY_TX, source: 0 },
				signal(),
			),
		).toEqual({ status: "reverted" });
	});

	it("passes every check for an activated merchant with two sources", async () => {
		const { family } = createNileFamily();
		const results = await family.check(
			{ network: NILE_ID, source: 0 },
			signal(),
		);
		expect(results.filter((result) => result.status !== "pass")).toEqual([]);
		expect(results.map((result) => result.id)).toEqual(
			expect.arrayContaining([
				"source_0_chain_reference",
				"source_0_history",
				`source_0_paused_${nileAsset.id}`,
				`source_0_fee_${nileAsset.id}`,
				`source_0_blacklist_${nileAsset.id}`,
				"source_0_receiving_account",
			]),
		);
	});

	it("fails a receiving account that holds USDT but was never activated", async () => {
		const { family } = createNileFamily({
			receivingAccount: NILE_RECORDED.tokensOnlyAccount,
		});
		const results = await family.check(
			{ network: NILE_ID, source: 0 },
			signal(),
		);
		expect(results).toContainEqual({
			id: "source_0_receiving_account",
			status: "fail",
			code: "STABLECOIN_RECEIVING_ACCOUNT_NOT_READY",
		});
		expect(results).toContainEqual({
			id: `source_0_balance_${nileAsset.id}`,
			status: "pass",
			code: null,
		});
	});

	it("warns on an empty account and on a missing verify source", async () => {
		const { family } = createNileFamily({
			receivingAccount: NILE_RECORDED.unactivated,
			sources: 1,
		});
		const results = await family.check(
			{ network: NILE_ID, source: 0 },
			signal(),
		);
		expect(results).toContainEqual({
			id: `source_0_balance_${nileAsset.id}`,
			status: "warn",
			code: "STABLECOIN_RECEIVING_ACCOUNT_EMPTY",
		});
		expect(results).toContainEqual({
			id: "verify_source",
			status: "warn",
			code: "STABLECOIN_VERIFY_SOURCE_UNSET",
		});
		expect(results).toContainEqual(
			expect.objectContaining({
				code: "STABLECOIN_RECEIVING_ACCOUNT_NOT_READY",
			}),
		);
	});

	it("flags a chain reference that does not match the genesis block", async () => {
		const { replay } = createNileFamily();
		const mismatched = createTronFamily({
			networks: [
				{
					id: "tron:728126428",
					chainReference: "728126428",
					sources: [{ url: NILE_BASE, apiKey: null }],
					assets: [],
					requestBudget: nileNetwork.request_budget,
				},
			],
			fetchFn: replay.fetchFn,
		});
		expect(
			await mismatched.check(
				{ network: "tron:728126428", source: 0 },
				signal(),
			),
		).toEqual([
			{
				id: "source_0_chain_reference",
				status: "fail",
				code: "STABLECOIN_CHAIN_MISMATCH",
			},
		]);
	});
});

describe("Tron rate limits", () => {
	for (const fault of [
		"computing_resources",
		"rate_limited",
		"forbidden",
	] as const) {
		it(`${fault} surfaces as a rate-limited ProviderUnavailableError from every read`, async () => {
			const { family, replay } = createNileFamily();
			replay.setFault(fault);
			const reads = [
				() => family.finalHead({ network: NILE_ID, source: 0 }, signal()),
				() =>
					family.scan(
						{
							network: NILE_ID,
							asset: nileAsset.id,
							recipient: NILE_RECORDED.merchant,
							after: NILE_AFTER.toString(),
							upTo: NILE_RECORDED.head,
							source: 0,
						},
						signal(),
					),
				() =>
					family.lookup(
						{ network: NILE_ID, txId: NILE_FINAL_TX, source: 0 },
						signal(),
					),
				() => family.check({ network: NILE_ID, source: 0 }, signal()),
			];
			for (const read of reads) {
				const error = await read().then(
					() => null,
					(caught: Error) => caught,
				);
				expect(error).toBeInstanceOf(ProviderUnavailableError);
				if (error instanceof ProviderUnavailableError) {
					expect(error.retryAfterMs).not.toBeNull();
				}
			}
		});
	}

	it("a lack of computing resources body moves no cursor, stores nothing and backs the source off", async () => {
		const { adapter, replay } = createNileAdapter({
			sources: 1,
			backoffMs: 60_000,
		});
		replay.setFault("computing_resources");
		const head = BigInt(NILE_RECORDED.head);
		const scan = () =>
			adapter.observe!.scan(
				{
					stream: NILE_ID,
					after: { order: NILE_AFTER, token: NILE_AFTER.toString() },
					upTo: { order: head, token: head.toString() },
					pending: [],
					now: new Date(),
				},
				signal(),
			);
		await expect(scan()).rejects.toBeInstanceOf(ProviderUnavailableError);
		const requestsAfterFault = replay.requests();
		replay.setFault("none");
		await expect(scan()).rejects.toBeInstanceOf(ProviderUnavailableError);
		expect(replay.requests()).toBe(requestsAfterFault);
	});
});

describe("Tron adapter", () => {
	it("refuses a refund destination that shares the payer's first and last four base58 characters", () => {
		const { adapter } = createNileAdapter({
			receivingAccount: NILE_RECORDED.tokensOnlyAccount,
		});
		const payer = NILE_RECORDED.merchant;
		const lookAlike = "TAM9XFmGTLWgGNgZw3eXwaXmKvkH4FtzFd";
		expect(canonicalTronAddress(lookAlike)).toBe(lookAlike);
		expect(payer).toBe("TAM9XFmGTLWgGNgZw3eXwaXmLqEExLtzFd");
		expect(
			adapter.collect!.refundDestination!({
				network: NILE_ID,
				destination: lookAlike,
				payer,
			}),
		).toEqual({ kind: "refused", reason: "look_alike" });
		expect(
			adapter.collect!.refundDestination!({
				network: NILE_ID,
				destination: payer,
				payer,
			}),
		).toEqual({ kind: "accepted", address: payer, matchesPayer: true });
	});

	it("stores a transaction reported as 0xABC… and scanned as abc… as one receipt", async () => {
		const { adapter } = createNileAdapter();
		const head = BigInt(NILE_RECORDED.head);
		const scanned = await adapter.observe!.scan(
			{
				stream: NILE_ID,
				after: { order: NILE_AFTER, token: NILE_AFTER.toString() },
				upTo: { order: head, token: head.toString() },
				pending: [],
				now: new Date(),
			},
			signal(),
		);
		const scannedFact = scanned.facts.find(
			(fact): fact is TransferFact => fact.kind === "transfer",
		);
		const reported = adapter.collect!.normalizeTransaction!(
			NILE_ID,
			`0x${NILE_FINAL_TX.toUpperCase()}`,
		);
		expect(reported).toBe(NILE_FINAL_TX);
		const looked = await adapter.collect!.lookup!(
			{
				network: NILE_ID,
				transaction: reported!,
				purpose: "settle",
				prior: null,
				events: [],
				now: new Date(),
			},
			signal(),
		);
		expect(looked.status).toBe("final");
		if (looked.status !== "final") return;
		expect(looked.transfers.map((fact) => fact.receipt)).toEqual([
			scannedFact?.receipt,
		]);
		expect(scannedFact).toMatchObject({
			transaction: NILE_FINAL_TX,
			receipt: `${NILE_FINAL_TX}:0`,
			amount: NILE_FINAL_AMOUNT,
			trust: "final",
		});
	});

	it("maps an out-of-energy transfer on a live attempt to a reverted failure with no receipt", async () => {
		const { adapter } = createNileAdapter({ extra: outOfEnergy });
		const result = await adapter.collect!.lookup!(
			{
				network: NILE_ID,
				transaction: OUT_OF_ENERGY_TX,
				purpose: "settle",
				prior: null,
				events: [],
				now: new Date(),
			},
			signal(),
		);
		expect(result).toEqual({ status: "failed", providerCode: "reverted" });
		expect(STABLECOIN_PROVIDER_ERRORS.codes.collect.get("reverted")).toBe(
			"transaction_reverted",
		);
	});

	it("gives inconclusive, not STABLECOIN_CHAIN_MISMATCH, when a source times out during check", async () => {
		const { adapter, replay } = createNileAdapter();
		replay.setFault("hang");
		const result = await adapter.check!(
			{ network: NILE_ID },
			AbortSignal.timeout(200),
		);
		expect(result.outcome).toBe("inconclusive");
		expect(result.code).not.toBe("STABLECOIN_CHAIN_MISMATCH");
	});

	it("describes a payment with no payment URI so the QR holds the bare address", () => {
		const { adapter } = createNileAdapter();
		const prepared = adapter.collect!.prepare({
			reference: "pi_pro_plan",
			network: NILE_ID,
			assetId: nileAsset.id,
			payer: null,
			expectedAmount: 10_350_000n,
			offset: 37n,
			entropy: new Uint8Array(16),
		});
		expect(prepared).toMatchObject({
			kind: "prepared",
			amount: 10_350_037n,
			nextAction: {
				type: "send_transfer",
				recipient: NILE_RECORDED.merchant,
				paymentUri: null,
				reference: null,
			},
		});
	});
});

describe("Tron scan cap", () => {
	const pinned = {
		...nileNetwork,
		request_budget: TRON_NETWORK_EVIDENCE[NILE_ID].request_budget,
	};
	const oneSource = [{ url: "https://tron.test", apiKey: null }];

	it("caps a scan at 10 transactions with one source and 4 with two at the pinned budget", () => {
		expect(
			tronMaxScanTransactions([
				{ network: pinned, sources: oneSource, assets: [nileAsset] },
			]),
		).toBe(10);
		expect(
			tronMaxScanTransactions([
				{
					network: pinned,
					sources: [...oneSource, { url: "https://verify.test", apiKey: null }],
					assets: [nileAsset],
				},
			]),
		).toBe(4);
	});

	it("scans a window of 30 matching transfers across successive capped scans, storing each once", async () => {
		const merchant = tronSimulatedAccount(new TextEncoder().encode("busy"));
		const payer = tronSimulatedAccount(new TextEncoder().encode("payer"));
		const word = (address: string) =>
			tronAddressBody(address).padStart(64, "0");
		const blockTime = (number: number) => 1_700_000_000_000 + number * 3_000;
		const transfers = Array.from({ length: 30 }, (_, index) => ({
			txId: (0xabc000 + index).toString(16).padStart(64, "0"),
			block: 100 + 2 * index,
		}));
		const fetchFn = async (
			input: string | URL | Request,
			init?: RequestInit,
		) => {
			const url = new URL(String(input));
			const body = init?.body ? JSON.parse(String(init.body)) : {};
			if (url.pathname === "/walletsolidity/getblock") {
				const number = Number(body.id_or_num ?? 200);
				return Response.json({
					blockID: number.toString(16).padStart(64, "0"),
					block_header: {
						raw_data: { number, timestamp: blockTime(number) },
					},
				});
			}
			if (url.pathname.endsWith("/events")) {
				return Response.json({
					success: true,
					data: [{ block_timestamp: blockTime(1_000) }],
				});
			}
			if (url.pathname.endsWith("/transactions/trc20")) {
				const min = Number(url.searchParams.get("min_timestamp"));
				const max = Number(url.searchParams.get("max_timestamp"));
				return Response.json({
					success: true,
					data: transfers.flatMap((transfer) => {
						const time = blockTime(transfer.block);
						return time >= min && time <= max
							? [
									{
										transaction_id: transfer.txId,
										block_timestamp: time,
										type: "Transfer",
									},
								]
							: [];
					}),
				});
			}
			if (url.pathname === "/walletsolidity/gettransactioninfobyid") {
				const transfer = transfers.find((item) => item.txId === body.value);
				return Response.json({
					id: transfer?.txId,
					blockNumber: transfer?.block,
					receipt: { result: "SUCCESS" },
					log: [
						{
							address: tronAddressBody(nileAsset.canonicalAddress),
							topics: [
								"ddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef",
								word(payer),
								word(merchant),
							],
							data: (1_000_000).toString(16).padStart(64, "0"),
						},
					],
				});
			}
			return Response.json({}, { status: 404 });
		};
		const adapter = createTronAdapter({
			networks: [
				{
					network: nileNetwork,
					receivingAccount: merchant,
					sources: oneSource,
					assets: [nileAsset],
				},
			],
			fetchFn,
			maxScanTransactions: tronMaxScanTransactions([
				{ network: pinned, sources: oneSource, assets: [nileAsset] },
			]),
		});
		const upTo = { order: 200n, token: "200" };
		let after = { order: 99n, token: "99" };
		const stored: string[] = [];
		let scans = 0;
		while (after.order < upTo.order) {
			scans += 1;
			expect(scans).toBeLessThanOrEqual(10);
			const scanned = await adapter.observe!.scan(
				{ stream: NILE_ID, after, upTo, pending: [], now: new Date() },
				signal(),
			);
			expect(scanned.next.order).toBeGreaterThan(after.order);
			expect(scanned.facts.every((fact) => fact.kind === "transfer")).toBe(
				true,
			);
			stored.push(
				...scanned.facts.flatMap((fact) =>
					fact.kind === "transfer" ? [fact.transaction] : [],
				),
			);
			after = scanned.next;
		}
		expect(scans).toBeGreaterThanOrEqual(3);
		expect(stored).toHaveLength(30);
		expect(new Set(stored)).toEqual(
			new Set(transfers.map((transfer) => transfer.txId)),
		);
	});
});
