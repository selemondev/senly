import { randomBytes, randomUUID } from "node:crypto";

import type { PublicLogger } from "@senly/logger";
import { authorizationMatchKey } from "@senly/provider";
import {
	createEvmAdapter,
	EVM_NETWORKS,
	type ViemModule,
} from "@senly/provider/stablecoins";
import { STABLECOIN_CATALOG } from "@senly/provider/stablecoins/catalog";
import { Currency, Price, Product } from "@senly/shared";
import { encodeFunctionData, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import {
	afterAll,
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
} from "vitest";
import * as z from "zod";

import { runWithClock } from "@/core/context/clock";
import { stripPrefix } from "@/core/db/utils";
import {
	assertInvariants,
	oneToOneSettlement,
	perCurrencyConservation,
} from "@/core/invariants";
import type {
	LedgerLeg,
	SettlementRow,
	Snapshot,
} from "@/core/invariants/types";
import { fromBaseUnits } from "@/core/payments/asset-amount";
import { transferReceiptKey } from "@/core/payments/contract";
import { CURSOR_EXPIRY_LAG_MS } from "@/core/payments/observe/thresholds";
import { ProviderRegistry } from "@/core/payments/provider-registry";
import {
	createX402Facilitator,
	type X402Facilitator,
} from "@/core/payments/x402/facilitator";
import { X402_HEALTH_PROVIDER } from "@/core/payments/x402/network-health";
import {
	createX402Protect,
	voidX402Payment,
	type X402ProtectOptions,
} from "@/core/payments/x402/protect";
import { loadCatalogPeer } from "@/core/providers/catalog";
import { handleAttemptExpire } from "@/core/queue/workers/neutral-payment-jobs";
import { handleReceiptVerify } from "@/core/queue/workers/neutral-receipts";
import { sweepLapsedX402Payments } from "@/core/queue/workers/x402-lapsed-sweep";
import {
	agentAuthorizationPolicyCreateRequestSchema,
	priceCreateSchema,
	productCreateRequestSchema,
} from "@/core/schemas";
import type { PaymentContext } from "@/core/types/context";
import { DEFAULT_VERSION } from "@/core/utils/version";
import {
	ANVIL_DEFAULT_RECIPIENT,
	ANVIL_DEFAULT_SENDER,
	anvilUnavailableReason,
	createAnvilHarness,
	type AnvilHarness,
} from "@/test-support/evm/anvil-harness";
import { EIP3009_TOKEN_RUNTIME_BYTECODE } from "@/test-support/evm/eip3009-token";
import {
	createTestClockApp,
	testClockUnavailable,
	type TestClockApp,
} from "@/test-support/test-clock-harness";
import {
	createFacilitatorTwin,
	EIP3009_TOKEN_ABI,
	TRANSFER_WITH_AUTHORIZATION_TYPES,
	type FacilitatorTwin,
} from "@/test-support/x402/facilitator-twin";

const PAYER_KEY: Hex =
	"0x7c852118294e51e653712a81e05800f419141751be58f605c371e15141b007a6";
const RESOURCE = "https://api.example.com/v1/market-data/quote";
const X402_NETWORK = "eip155:84532";
const PRICE_MINOR = 5;
const CLIENT_TIMEOUT_MS = 3_000;
const FIXTURE_TOKEN_DOMAIN = { name: "USD Coin", version: "2" } as const;

const envelopeSchema = z.object({
	error: z.object({
		code: z.string(),
		context: z
			.object({
				reason: z.string().nullable().optional(),
				code: z.string().optional(),
			})
			.optional(),
	}),
});

const requiredSchema = z.object({
	x402Version: z.literal(2),
	accepts: z
		.array(
			z.object({
				scheme: z.literal("exact"),
				network: z.string(),
				amount: z.string(),
				asset: z.string(),
				payTo: z.string(),
				maxTimeoutSeconds: z.number(),
				extra: z.object({ name: z.string(), version: z.string() }),
			}),
		)
		.min(1),
});

const settledSchema = z.object({
	success: z.literal(true),
	transaction: z.string(),
});

type Accepted = z.infer<typeof requiredSchema>["accepts"][number];

const decodeHeader = <S extends z.ZodType>(schema: S, value: string | null) =>
	schema.parse(JSON.parse(Buffer.from(value ?? "", "base64").toString("utf8")));

const errorOf = async (response: Response) =>
	envelopeSchema.parse(await response.json()).error;

const recordingLogger = (
	inner: PublicLogger,
	lines: string[],
): PublicLogger => ({
	set: (fields) => {
		lines.push(JSON.stringify(fields));
		inner.set(fields);
	},
	info: (message, fields) => {
		lines.push(JSON.stringify([message, fields]));
		inner.info(message, fields);
	},
	warn: (message, fields) => {
		lines.push(JSON.stringify([message, fields]));
		inner.warn(message, fields);
	},
	logWarning: (message, fields) => {
		lines.push(JSON.stringify([message, fields]));
		inner.logWarning(message, fields);
	},
	error: (error, fields) => {
		lines.push(
			JSON.stringify([
				error instanceof Error ? [error.message, error.stack] : error,
				fields,
			]),
		);
		inner.error(error, fields);
	},
	flush: () => inner.flush(),
});

const unavailable = anvilUnavailableReason() ?? testClockUnavailable();

describe.skipIf(unavailable !== null)(
	"senly.x402.protect against the HTTP facilitator twin on Anvil",
	() => {
		const network = EVM_NETWORKS.find(({ id }) => id === "base-sepolia")!;
		const usdc = network.assets.find(
			(asset) => asset.symbol === "USDC" && asset.x402 !== undefined,
		)!;
		const payer = privateKeyToAccount(PAYER_KEY);
		const receiving = ANVIL_DEFAULT_RECIPIENT.toLowerCase();
		const signatures: string[] = [];
		const logLines: string[] = [];
		const handled = { count: 0 };
		let anvil: AnvilHarness;
		let app: TestClockApp;
		let twin: FacilitatorTwin;
		let registry: ProviderRegistry;
		let context: PaymentContext;
		let facilitator: X402Facilitator;
		let accepted: Accepted;
		let customerId: string;
		let identityId: string;
		let policyId: string;
		let priceId: string;

		const protect = (
			overrides: Partial<Pick<X402ProtectOptions, "handler">> & {
				policy?: string;
			} = {},
		) =>
			createX402Protect(
				async () => ({ ...context, x402Facilitator: facilitator }),
				{
					price: priceId,
					resource: () => RESOURCE,
					identify: () => ({
						customer_id: customerId,
						agent_identity_id: identityId,
						authorization_policy_id: overrides.policy ?? policyId,
					}),
					handler:
						overrides.handler ??
						(async () => {
							handled.count += 1;
							return Response.json({ quote: 101.25 });
						}),
				},
			);

		const present = (
			route: (request: Request) => Promise<Response>,
			header?: string,
		) =>
			route(
				new Request(RESOURCE, {
					method: "GET",
					headers: header === undefined ? {} : { "PAYMENT-SIGNATURE": header },
				}),
			);

		const sign = async (validBefore: number) => {
			const nonce: Hex = `0x${randomBytes(32).toString("hex")}`;
			const message = {
				from: payer.address,
				to: `0x${accepted.payTo.slice(2)}`,
				value: BigInt(accepted.amount),
				validAfter: 0n,
				validBefore: BigInt(validBefore),
				nonce,
			} as const;
			const signature = await payer.signTypedData({
				domain: {
					...FIXTURE_TOKEN_DOMAIN,
					chainId: network.chainId,
					verifyingContract: `0x${accepted.asset.slice(2)}`,
				},
				types: TRANSFER_WITH_AUTHORIZATION_TYPES,
				primaryType: "TransferWithAuthorization",
				message,
			});
			signatures.push(signature);
			const encode = (presentedValidBefore: string) =>
				Buffer.from(
					JSON.stringify({
						x402Version: 2,
						resource: { url: RESOURCE },
						accepted,
						payload: {
							signature,
							authorization: {
								...message,
								value: message.value.toString(),
								validAfter: "0",
								validBefore: presentedValidBefore,
							},
						},
					}),
				).toString("base64");
			return {
				nonce,
				header: encode(message.validBefore.toString()),
				expired: encode("1000"),
			};
		};

		const nowSeconds = () => Math.floor(Date.now() / 1000);

		const rowFor = async (nonce: string) =>
			(
				await app.database.pool.query<{
					id: string;
					status: string;
					send_status: string;
					payment_intent_id: string;
					attempt_id: string;
					facilitator_transaction: string | null;
					claimed_until: Date | null;
				}>("select * from x402_payments where nonce = $1", [
					nonce.toLowerCase(),
				])
			).rows;

		const x402Rows = async () =>
			Number(
				(
					await app.database.pool.query<{ count: string }>(
						"select count(*)::text as count from x402_payments",
					)
				).rows[0]!.count,
			);

		const legsFor = async (intentId: string) =>
			(
				await app.database.pool.query<{
					account: string;
					direction: string;
					amount: string;
					currency: string;
				}>(
					`select account, direction, amount::text as amount, currency from ledger_entries
					  where source_type = 'payment_intent' and source_id = $1
					  order by account, direction`,
					[stripPrefix(intentId)],
				)
			).rows.map((leg) => [
				leg.account,
				leg.direction,
				Number(leg.amount),
				leg.currency,
			]);

		const verifyReceipt = (receiptId: string) =>
			handleReceiptVerify(
				{ receipt_id: receiptId, network: network.id, flow: "PAYER_TRANSFER" },
				{
					context,
					adapter: app.context.adapter,
					internalAdapter: app.context.internalAdapter,
					queues: app.context.internalQueues,
					apiVersion: DEFAULT_VERSION,
				},
			);

		const recordedLongAgo = (attemptId: string) =>
			app.database.pool.query(
				"update x402_payments set created_at = created_at - interval '1 hour' where attempt_id = $1",
				[stripPrefix(attemptId)],
			);

		const expireAttempt = async (
			attemptId: string,
			options: { validityPassed?: boolean; jobContext?: PaymentContext } = {},
		) => {
			const { internalAdapter } = app.context;
			const { pool } = app.database;
			if (options.validityPassed !== false) {
				await recordedLongAgo(attemptId);
			}
			const [window] = (
				await pool.query<{ account: string; watch_until: Date }>(
					`update payment_attempts
					    set expires_at = created_at + interval '15 minutes',
					        watch_until = created_at + interval '25 minutes'
					  where id = $1
					  returning account, watch_until`,
					[stripPrefix(attemptId)],
				)
			).rows;
			if (window === undefined) throw new Error(`no attempt ${attemptId}`);
			const at = new Date(
				window.watch_until.getTime() + CURSOR_EXPIRY_LAG_MS + 60_000,
			);
			await pool.query(
				`insert into provider_watch_cursors
				   (id, provider, network, account, stream, position_order, position_token, updated_at)
				 values ($1, 'EVM', $2, $3, $2, 1, '1', $4)
				 on conflict (provider, network, account, stream)
				 do update set updated_at = excluded.updated_at`,
				[randomUUID(), network.id, window.account, at],
			);
			return runWithClock({ now: () => at, testClockId: null }, () =>
				handleAttemptExpire(
					{ attempt_id: attemptId, network: network.id },
					{
						context: options.jobContext ?? context,
						adapter: app.context.adapter,
						internalAdapter,
						queues: app.context.internalQueues,
						apiVersion: DEFAULT_VERSION,
					},
				),
			);
		};

		const sweepLapsed = (jobContext: PaymentContext = context, limit = 100) =>
			runWithClock(
				{ now: () => new Date(Date.now() + 3_600_000), testClockId: null },
				() =>
					sweepLapsedX402Payments(
						{
							context: jobContext,
							adapter: app.context.adapter,
							internalAdapter: app.context.internalAdapter,
							queues: app.context.internalQueues,
							apiVersion: DEFAULT_VERSION,
						},
						limit,
					),
			);

		const unreadableRegistry = (reads = { count: 0 }) => {
			const evm = registry.adapter("EVM");
			return new ProviderRegistry().register({
				...evm,
				authorization: {
					...evm.authorization!,
					used: async () => {
						reads.count += 1;
						throw new Error("every RPC source failed");
					},
				},
			});
		};

		const lapsedPayment = async () => {
			const { nonce, row } = await unsettledPayment();
			expect(
				await expireAttempt(row.attempt_id, { validityPassed: false }),
			).toMatchObject({ status: "expired" });
			await recordedLongAgo(row.attempt_id);
			return { nonce, row };
		};

		const paymentState = async (row: {
			id: string;
			attempt_id: string;
			payment_intent_id: string;
		}) => {
			const { internalAdapter } = app.context;
			return {
				payment: await internalAdapter.findX402PaymentById(row.id),
				attempt: await internalAdapter.findPaymentAttempt(row.attempt_id),
				intent: await internalAdapter.findPaymentIntentById(
					row.payment_intent_id,
				),
				canceled: await canceledEvents(row.payment_intent_id),
			};
		};

		const statusesFor = async (row: {
			attempt_id: string;
			payment_intent_id: string;
		}) => {
			const { internalAdapter } = app.context;
			return {
				attempt: (await internalAdapter.findPaymentAttempt(row.attempt_id))
					?.status,
				intent: (
					await internalAdapter.findPaymentIntentById(row.payment_intent_id)
				)?.status,
			};
		};

		const canceledEvents = async (intentId: string) =>
			Number(
				(
					await app.database.pool.query<{ count: string }>(
						`select count(*)::text as count from events
						  where type = 'payment_intent.canceled' and object_id = $1`,
						[stripPrefix(intentId)],
					)
				).rows[0]!.count,
			);

		const unsettledPayment = async () => {
			const { nonce, header } = await sign(nowSeconds() + 90);
			const response = await present(
				protect({ handler: async () => new Response("boom", { status: 500 }) }),
				header,
			);
			expect(response.status).toBe(500);
			const [row] = await rowFor(nonce);
			const payment = await app.context.internalAdapter.findX402PaymentById(
				row!.id,
			);
			return { nonce, row: row!, payment: payment! };
		};

		const verifyDetected = async (transaction: string) => {
			const receipts = (
				await app.database.pool.query<{ id: string }>(
					"select id from payment_receipts where provider_transaction_id like $1",
					[`${transaction}%`],
				)
			).rows;
			expect(receipts).toHaveLength(1);
			return verifyReceipt(receipts[0]!.id);
		};

		const observeLanded = async (transaction: string) => {
			const looked = await registry.adapter("EVM").collect!.lookup(
				{
					network: network.id,
					transaction,
					flow: "PAYER_TRANSFER",
					purpose: "recheck",
					prior: null,
					events: [],
					now: new Date(),
				},
				AbortSignal.timeout(30_000),
			);
			if (looked.status !== "final") {
				throw new Error(`landed transfer lookup answered ${looked.status}`);
			}
			const [transfer] = looked.transfers;
			if (transfer === undefined)
				throw new Error("no transfer in the landed tx");
			type OriginRecord = {
				source: number;
				sources: number;
				blockId: string;
				eventIndex?: number;
				id?: string;
			};
			let origin: OriginRecord | null = null;
			if (transfer.origin !== null) {
				origin = {
					source: transfer.origin.source,
					sources: transfer.origin.sources,
					blockId: transfer.origin.blockId,
				};
				if (transfer.origin.eventIndex !== undefined) {
					origin.eventIndex = transfer.origin.eventIndex;
				}
				if (transfer.origin.id !== undefined) {
					origin.id = transfer.origin.id;
				}
			}
			const receipt = await app.context.internalAdapter.createPaymentReceipt({
				provider: "EVM",
				network: transfer.network,
				asset_id: transfer.assetId,
				asset_amount: transfer.amount.toString(),
				provider_transaction_id: transferReceiptKey(transfer),
				payment_reference:
					transfer.matchKeys[0] ?? transferReceiptKey(transfer),
				amount: fromBaseUnits(transfer.amount, usdc).value.amount,
				currency: Currency.USD,
				provider_transaction_time: transfer.occurredAt
					.toISOString()
					.replace(/[-:T.Z]/g, "")
					.slice(0, 14),
				occurred_at: Math.floor(transfer.occurredAt.getTime() / 1000),
				account: transfer.to,
				payer_phone_number: "",
				payer_type: "address",
				payer_identifier: transfer.from,
				payer_is_masked: false,
				raw: {
					transaction: transfer.transaction,
					origin,
					match_keys: [...transfer.matchKeys],
				},
			});
			return verifyReceipt(receipt.id);
		};

		const snapshot = async (): Promise<Snapshot> => {
			const { pool } = app.database;
			const legs = await pool.query<{
				entry_group_id: string;
				account: string;
				direction: "DEBIT" | "CREDIT";
				amount: string;
				currency: string;
				source_type: string;
				source_id: string;
				provider: string | null;
			}>(
				"select entry_group_id, account, direction, amount::text as amount, currency, source_type, source_id, provider from ledger_entries",
			);
			const settled = await pool.query<{
				provider_transaction_id: string;
				payment_intent_id: string;
				entry_group_id: string | null;
			}>(
				`select r.provider_transaction_id, r.payment_intent_id::text as payment_intent_id,
				        (select l.entry_group_id::text from ledger_entries l
				          where l.source_type = 'payment_intent'
				            and l.source_id = r.payment_intent_id::text
				            and l.account = 'PROVIDER_CLEARING') as entry_group_id
				   from payment_receipts r
				  where r.payment_intent_id is not null`,
			);
			const ledgerLegs: LedgerLeg[] = legs.rows.map((row) => ({
				entryGroupId: row.entry_group_id,
				account: row.account,
				direction: row.direction,
				amount: Number(row.amount),
				currency: row.currency,
				sourceType: row.source_type,
				sourceId: row.source_id,
				provider: row.provider,
			}));
			const settlements: SettlementRow[] = settled.rows.map((row) => ({
				providerEventId: row.provider_transaction_id,
				paymentIntentId: row.payment_intent_id,
				ledgerEntryGroupId: row.entry_group_id,
			}));
			return { ledgerLegs, settlements };
		};

		const assertMoneyInvariants = async () => {
			const state = await snapshot();
			assertInvariants(state);
			assertInvariants(state, [oneToOneSettlement, perCurrencyConservation]);
			expect(await app.ledgerViolations()).toEqual([]);
		};

		beforeAll(async () => {
			anvil = await createAnvilHarness({ chainId: network.chainId });
			await anvil.rpc("anvil_setCode", [
				usdc.address,
				EIP3009_TOKEN_RUNTIME_BYTECODE,
			]);
			await anvil.rpc("eth_sendTransaction", [
				{
					from: ANVIL_DEFAULT_SENDER,
					to: usdc.address,
					data: encodeFunctionData({
						abi: EIP3009_TOKEN_ABI,
						functionName: "mint",
						args: [payer.address, 100_000_000n],
					}),
					gas: "0x100000",
				},
			]);
			await anvil.mine(3);
			twin = await createFacilitatorTwin({ anvil, network: X402_NETWORK });
			app = await createTestClockApp();
			// SAFETY: loadCatalogPeer("evm") returns the installed viem module matching ViemModule.
			const viem = (await loadCatalogPeer(
				"evm",
				STABLECOIN_CATALOG,
			)) as ViemModule;
			registry = new ProviderRegistry().register(
				createEvmAdapter({
					viem,
					networks: [
						{
							network,
							receivingAccount: receiving,
							rpcUrls: [anvil.rpcUrl],
							assets: [usdc],
						},
					],
				}),
			);
			context = {
				...app.context,
				logger: recordingLogger(app.context.logger, logLines),
				paymentRegistry: registry,
				internalQueues: undefined,
			};
			const { internalAdapter } = app.context;
			await internalAdapter.recordProviderNetworkHealth({
				provider: X402_HEALTH_PROVIDER,
				network: X402_NETWORK,
				outcome: "passed",
				code: null,
				checkedAt: new Date(),
			});
			customerId = (
				await internalAdapter.createCustomer({
					email: `x402-twin-${randomUUID()}@example.com`,
					first_name: "Agent",
				})
			).id;
			identityId = (
				await internalAdapter.createAgentIdentity({ name: "Market data agent" })
			).id;
			policyId = (
				await internalAdapter.createAgentAuthorizationPolicy(
					agentAuthorizationPolicyCreateRequestSchema.parse({
						agent_identity_id: identityId,
						name: "Paid calls",
						limits: [{ currency: Currency.USD, max_amount: 1_000 }],
						allowed_providers: ["EVM"],
					}),
				)
			).id;
			const product = await internalAdapter.createProduct(
				productCreateRequestSchema.parse({
					name: `Quote ${randomUUID()}`,
					type: Product.SERVICE,
				}),
			);
			priceId = (
				await internalAdapter.createPrice(
					priceCreateSchema.parse({
						product_id: product.id,
						unit_amount: PRICE_MINOR,
						currency: Currency.USD,
						type: Price.ONE_TIME,
					}),
				)
			).id;
		}, 300_000);

		beforeEach(async () => {
			facilitator = createX402Facilitator({
				settings: twin.settings,
				logger: context.logger,
				timeout: (ms) => AbortSignal.timeout(Math.min(ms, CLIENT_TIMEOUT_MS)),
			});
			if (accepted === undefined) {
				const unpaid = await present(protect());
				const [first] = decodeHeader(
					requiredSchema,
					unpaid.headers.get("PAYMENT-REQUIRED"),
				).accepts;
				accepted = first!;
			}
		});

		afterEach(() => {
			facilitator.shutdown();
			twin.reset();
		});

		afterAll(async () => {
			await twin?.close();
			await app?.teardown();
			await anvil?.teardown();
		}, 60_000);

		test("an unpaid request answers 402 with the USD 0.05 requirements and writes no row", async () => {
			const before = await x402Rows();
			const verifies = twin.calls.verify;
			const response = await present(protect());
			expect(response.status).toBe(402);
			expect((await errorOf(response)).code).toBe("X402_PAYMENT_REQUIRED");
			expect(
				decodeHeader(requiredSchema, response.headers.get("PAYMENT-REQUIRED"))
					.accepts,
			).toEqual([
				expect.objectContaining({
					network: X402_NETWORK,
					amount: "50000",
					payTo: receiving,
				}),
			]);
			expect(await x402Rows()).toBe(before);
			expect(twin.calls.verify).toBe(verifies);
			await assertMoneyInvariants();
		});

		test("a paid request settles once over HTTP and books one USD 0.05 capture", async () => {
			const { nonce, header } = await sign(nowSeconds() + 90);
			const handledBefore = handled.count;
			const settles = twin.calls.settle;
			const response = await present(protect(), header);
			expect(response.status, await response.clone().text()).toBe(200);
			expect(await response.json()).toEqual({ quote: 101.25 });
			expect(handled.count).toBe(handledBefore + 1);
			expect(twin.calls.settle).toBe(settles + 1);
			const { transaction } = decodeHeader(
				settledSchema,
				response.headers.get("PAYMENT-RESPONSE"),
			);
			expect(transaction).toBe(twin.landed.at(-1));
			const [row] = await rowFor(nonce);
			expect(row).toMatchObject({
				status: "DELIVERED",
				send_status: "answered",
				facilitator_transaction: transaction,
			});
			expect(await verifyDetected(transaction)).toMatchObject({
				status: "final",
				matched: true,
			});
			expect(await legsFor(row!.payment_intent_id)).toEqual([
				["PROVIDER_CLEARING", "DEBIT", PRICE_MINOR, "USD"],
				["REVENUE", "CREDIT", PRICE_MINOR, "USD"],
			]);
			await assertMoneyInvariants();
		}, 120_000);

		test("a handler error answers unpaid and never calls /settle, and the payment is voided when its attempt expires", async () => {
			const { nonce, header } = await sign(nowSeconds() + 90);
			const settles = twin.calls.settle;
			const landed = twin.landed.length;
			const response = await present(
				protect({ handler: async () => new Response("boom", { status: 500 }) }),
				header,
			);
			expect(response.status).toBe(500);
			expect(twin.calls.settle).toBe(settles);
			expect(twin.landed).toHaveLength(landed);
			expect((await rowFor(nonce))[0]).toMatchObject({
				status: "VERIFIED",
				send_status: "not_sent",
				claimed_until: null,
			});
			const [row] = await rowFor(nonce);
			expect(await expireAttempt(row!.attempt_id)).toMatchObject({
				status: "expired",
			});
			expect((await rowFor(nonce))[0]).toMatchObject({
				status: "VOIDED",
				send_status: "not_sent",
			});
			expect(await statusesFor(row!)).toEqual({
				attempt: "FAILED",
				intent: "CANCELED",
			});
			await assertMoneyInvariants();
		}, 120_000);

		test("a made-up /settle transaction delivers nothing, a retry neither reruns the handler nor settles again, and the expired attempt voids the payment", async () => {
			twin.faults.broadcast = "none";
			const { nonce, header } = await sign(nowSeconds() + 90);
			const handledBefore = handled.count;
			const landed = twin.landed.length;
			const first = await present(protect(), header);
			expect(first.status).toBe(503);
			expect((await errorOf(first)).code).toBe("X402_SETTLEMENT_UNCONFIRMED");
			const [row] = await rowFor(nonce);
			expect(row).toMatchObject({ status: "UNCONFIRMED" });
			expect(twin.landed).toHaveLength(landed);

			const settles = twin.calls.settle;
			const retried = await present(protect(), header);
			expect(retried.status).toBe(503);
			expect((await errorOf(retried)).context?.reason).toBe("not_detected");
			expect(handled.count).toBe(handledBefore + 1);
			expect(twin.calls.settle).toBe(settles);
			expect(await legsFor(row!.payment_intent_id)).toEqual([]);

			expect(await expireAttempt(row!.attempt_id)).toMatchObject({
				status: "expired",
			});
			expect((await rowFor(nonce))[0]).toMatchObject({
				status: "VOIDED",
				send_status: "answered",
			});
			const closed = await present(protect(), header);
			expect(closed.status).toBe(409);
			expect((await errorOf(closed)).code).toBe("X402_PAYMENT_ALREADY_USED");
			expect(handled.count).toBe(handledBefore + 1);
			await assertMoneyInvariants();
		}, 120_000);

		test("a /settle timeout whose transfer lands is never voided (#2013): the retry answers 503 no_transaction, the expired attempt keeps the payment, and the landed transfer is captured once as CREDITS_LIABILITY", async () => {
			twin.faults.answer = "timeout";
			const { nonce, header } = await sign(nowSeconds() + 90);
			const handledBefore = handled.count;
			const landed = twin.landed.length;
			const first = await present(protect(), header);
			expect(first.status).toBe(503);
			expect((await errorOf(first)).context?.reason).toBe("no_transaction");
			expect(twin.landed).toHaveLength(landed + 1);
			const [row] = await rowFor(nonce);
			expect(row).toMatchObject({
				status: "UNCONFIRMED",
				send_status: "outcome_unknown",
				facilitator_transaction: null,
			});

			twin.faults.answer = "success";
			const settles = twin.calls.settle;
			const retried = await present(protect(), header);
			expect(retried.status).toBe(503);
			expect((await errorOf(retried)).context?.reason).toBe("no_transaction");
			expect(handled.count).toBe(handledBefore + 1);
			expect(twin.calls.settle).toBe(settles);

			expect(await expireAttempt(row!.attempt_id)).toMatchObject({
				status: "expired",
			});
			expect((await rowFor(nonce))[0]).toMatchObject({
				status: "UNCONFIRMED",
				send_status: "outcome_unknown",
			});
			expect((await statusesFor(row!)).intent).not.toBe("CANCELED");

			expect(await observeLanded(twin.landed.at(-1)!)).toMatchObject({
				status: "final",
				matched: true,
			});
			expect((await rowFor(nonce))[0]?.status).toBe("UNDELIVERED");
			expect(await legsFor(row!.payment_intent_id)).toEqual([
				["PROVIDER_CLEARING", "DEBIT", PRICE_MINOR, "USD"],
				["CREDITS_LIABILITY", "CREDIT", PRICE_MINOR, "USD"],
			]);

			const closed = await present(protect(), header);
			expect(closed.status).toBe(409);
			expect((await errorOf(closed)).code).toBe("X402_PAYMENT_ALREADY_USED");
			expect(handled.count).toBe(handledBefore + 1);
			await assertMoneyInvariants();
		}, 120_000);

		test("a /settle timeout whose transfer never lands is voided when its attempt expires after validBefore (#2013): the retry answers 409, and a transfer landing later is captured as CREDITS_LIABILITY", async () => {
			twin.faults.answer = "timeout";
			twin.faults.broadcast = "held";
			const { nonce, header } = await sign(nowSeconds() + 90);
			const handledBefore = handled.count;
			const landed = twin.landed.length;
			const first = await present(protect(), header);
			expect(first.status).toBe(503);
			expect((await errorOf(first)).context?.reason).toBe("no_transaction");
			expect(twin.landed).toHaveLength(landed);
			const [row] = await rowFor(nonce);
			expect(row).toMatchObject({
				status: "UNCONFIRMED",
				send_status: "outcome_unknown",
				facilitator_transaction: null,
			});

			expect(await expireAttempt(row!.attempt_id)).toMatchObject({
				status: "expired",
			});
			expect((await rowFor(nonce))[0]).toMatchObject({
				status: "VOIDED",
				send_status: "outcome_unknown",
				facilitator_transaction: null,
				claimed_until: null,
			});
			expect(await statusesFor(row!)).toEqual({
				attempt: "FAILED",
				intent: "CANCELED",
			});
			expect(await canceledEvents(row!.payment_intent_id)).toBe(1);

			const settles = twin.calls.settle;
			const retried = await present(protect(), header);
			expect(retried.status).toBe(409);
			expect(await errorOf(retried)).toMatchObject({
				code: "X402_PAYMENT_ALREADY_USED",
				context: { reason: "closed" },
			});
			expect(handled.count).toBe(handledBefore + 1);
			expect(twin.calls.settle).toBe(settles);
			expect(await legsFor(row!.payment_intent_id)).toEqual([]);

			const [transaction] = await twin.broadcastHeld();
			expect(await observeLanded(transaction!)).toMatchObject({
				status: "final",
				matched: true,
			});
			expect((await rowFor(nonce))[0]?.status).toBe("UNDELIVERED");
			expect(await legsFor(row!.payment_intent_id)).toEqual([
				["PROVIDER_CLEARING", "DEBIT", PRICE_MINOR, "USD"],
				["CREDITS_LIABILITY", "CREDIT", PRICE_MINOR, "USD"],
			]);
			await assertMoneyInvariants();
		}, 120_000);

		test("an expired /settle timeout is never voided while Senly holds a receipt bound by its authorization, even when the chain reads it unused", async () => {
			twin.faults.answer = "timeout";
			twin.faults.broadcast = "held";
			const { nonce, header } = await sign(nowSeconds() + 90);
			expect((await present(protect(), header)).status).toBe(503);
			const [row] = await rowFor(nonce);
			const seen = await app.context.internalAdapter.createPaymentReceipt({
				provider: "EVM",
				network: network.id,
				asset_id: usdc.id,
				asset_amount: accepted.amount,
				provider_transaction_id: `0x${randomBytes(32).toString("hex")}:0`,
				payment_reference: authorizationMatchKey({
					assetId: usdc.id,
					payer: payer.address,
					nonce,
				}),
				amount: PRICE_MINOR,
				currency: Currency.USD,
				provider_transaction_time: "20260101000000",
				occurred_at: nowSeconds(),
				account: receiving,
				payer_phone_number: "",
				payer_type: "address",
				payer_identifier: payer.address.toLowerCase(),
				payer_is_masked: false,
				raw: {},
			});
			await app.database.pool.query(
				"update payment_receipts set status = 'NEEDS_REVIEW' where id = $1",
				[stripPrefix(seen.id)],
			);

			expect(await expireAttempt(row!.attempt_id)).toMatchObject({
				status: "expired",
			});
			expect((await rowFor(nonce))[0]).toMatchObject({
				status: "UNCONFIRMED",
				send_status: "outcome_unknown",
			});
			expect((await statusesFor(row!)).intent).not.toBe("CANCELED");
			await assertMoneyInvariants();
		}, 120_000);

		test("a SETTLING payment whose claim lapsed and whose transfer never landed is voided at expiry, with one payment_intent.canceled event", async () => {
			const { nonce, row, payment } = await unsettledPayment();
			const lapsed = new Date(Date.now() - 60_000);
			const { internalAdapter } = app.context;
			await internalAdapter.claimX402Payment(payment.id, {
				now: new Date(),
				until: lapsed,
			});
			expect(
				(
					await internalAdapter.moveX402Payment(
						payment.id,
						{ type: "REQUEST_SETTLE" },
						{ claimed_until: lapsed, send_status: "sent" },
					)
				)?.status,
			).toBe("SETTLING");

			expect(await expireAttempt(row.attempt_id)).toMatchObject({
				status: "expired",
			});
			expect((await rowFor(nonce))[0]).toMatchObject({
				status: "VOIDED",
				claimed_until: null,
			});
			expect(await statusesFor(row)).toEqual({
				attempt: "FAILED",
				intent: "CANCELED",
			});
			expect(await canceledEvents(row.payment_intent_id)).toBe(1);
			await assertMoneyInvariants();
		}, 120_000);

		test("a payment whose claim is still live is never voided at expiry", async () => {
			const { nonce, row, payment } = await unsettledPayment();
			await app.context.internalAdapter.claimX402Payment(payment.id, {
				now: new Date(),
				until: new Date(Date.now() + 3_600_000),
			});

			expect(await expireAttempt(row.attempt_id)).toMatchObject({
				status: "expired",
			});
			expect((await rowFor(nonce))[0]?.status).toBe("CLAIMED");
			expect((await statusesFor(row)).intent).not.toBe("CANCELED");
			expect(await canceledEvents(row.payment_intent_id)).toBe(0);
			await assertMoneyInvariants();
		}, 120_000);

		test("a void that read the payment before a request claimed it finds the claim under the lock and changes nothing", async () => {
			const { nonce, row, payment } = await unsettledPayment();
			expect(payment.claimed_until).toBeNull();
			await app.context.internalAdapter.claimX402Payment(payment.id, {
				now: new Date(),
				until: new Date(Date.now() + 30_000),
			});

			expect(
				await voidX402Payment(context, payment, payment.claimed_until, {}),
			).toBeNull();
			expect((await rowFor(nonce))[0]?.status).toBe("CLAIMED");
			expect(await statusesFor(row)).toEqual({
				attempt: expect.not.stringMatching(/^FAILED$/),
				intent: "PROCESSING",
			});
			expect(await canceledEvents(row.payment_intent_id)).toBe(0);
		}, 120_000);

		test("an expiry that cannot read the authorization state is delayed and leaves the payment, attempt and intent as they were", async () => {
			const { nonce, row } = await unsettledPayment();
			const unreadable = unreadableRegistry();
			const before = await statusesFor(row);

			expect(
				await expireAttempt(row.attempt_id, {
					jobContext: { ...context, paymentRegistry: unreadable },
				}),
			).toEqual({
				status: "delayed_for_authorization",
				attemptId: expect.any(String),
			});
			expect((await rowFor(nonce))[0]?.status).toBe("VERIFIED");
			expect(await statusesFor(row)).toEqual(before);
			expect(await canceledEvents(row.payment_intent_id)).toBe(0);
		}, 120_000);

		test("an expiry that runs less than 120 seconds after the payment was recorded never voids it", async () => {
			const { nonce, row } = await unsettledPayment();

			expect(
				await expireAttempt(row.attempt_id, { validityPassed: false }),
			).toMatchObject({ status: "expired" });
			expect((await rowFor(nonce))[0]?.status).toBe("VERIFIED");
			expect((await statusesFor(row)).intent).not.toBe("CANCELED");
			expect(await canceledEvents(row.payment_intent_id)).toBe(0);
		}, 120_000);

		test("the lapsed sweep voids an UNCONFIRMED payment with no transaction whose attempt already FAILED (#2024): the retry answers 409, and a second run changes nothing", async () => {
			twin.faults.answer = "timeout";
			twin.faults.broadcast = "held";
			const { nonce, header } = await sign(nowSeconds() + 90);
			const handledBefore = handled.count;
			expect((await present(protect(), header)).status).toBe(503);
			const [row] = await rowFor(nonce);
			expect(row).toMatchObject({
				status: "UNCONFIRMED",
				send_status: "outcome_unknown",
				facilitator_transaction: null,
			});
			expect(
				await expireAttempt(row!.attempt_id, { validityPassed: false }),
			).toMatchObject({ status: "expired" });
			expect((await rowFor(nonce))[0]?.status).toBe("UNCONFIRMED");
			expect((await statusesFor(row!)).attempt).toBe("FAILED");
			expect((await statusesFor(row!)).intent).not.toBe("CANCELED");
			await recordedLongAgo(row!.attempt_id);

			await sweepLapsed();
			expect((await rowFor(nonce))[0]).toMatchObject({
				status: "VOIDED",
				send_status: "outcome_unknown",
				facilitator_transaction: null,
				claimed_until: null,
			});
			expect(await statusesFor(row!)).toEqual({
				attempt: "FAILED",
				intent: "CANCELED",
			});
			expect(await canceledEvents(row!.payment_intent_id)).toBe(1);

			const settled = await paymentState(row!);
			await sweepLapsed();
			expect(await paymentState(row!)).toEqual(settled);

			const settles = twin.calls.settle;
			const retried = await present(protect(), header);
			expect(retried.status).toBe(409);
			expect(await errorOf(retried)).toMatchObject({
				code: "X402_PAYMENT_ALREADY_USED",
				context: { reason: "closed" },
			});
			expect(handled.count).toBe(handledBefore + 1);
			expect(twin.calls.settle).toBe(settles);
			expect(await legsFor(row!.payment_intent_id)).toEqual([]);
			await assertMoneyInvariants();
		}, 120_000);

		test("the lapsed sweep never voids a SETTLING payment while its claim is live, and voids it once the claim lapses with no transfer (#2024)", async () => {
			const { nonce, row, payment } = await unsettledPayment();
			const { internalAdapter } = app.context;
			const live = new Date(Date.now() + 3_600_000);
			await internalAdapter.claimX402Payment(payment.id, {
				now: new Date(),
				until: live,
			});
			expect(
				(
					await internalAdapter.moveX402Payment(
						payment.id,
						{ type: "REQUEST_SETTLE" },
						{ claimed_until: live, send_status: "sent" },
					)
				)?.status,
			).toBe("SETTLING");
			expect(await expireAttempt(row.attempt_id)).toMatchObject({
				status: "expired",
			});
			expect((await rowFor(nonce))[0]?.status).toBe("SETTLING");
			expect((await statusesFor(row)).attempt).toBe("FAILED");

			await sweepLapsed();
			expect((await rowFor(nonce))[0]?.status).toBe("SETTLING");
			expect((await statusesFor(row)).intent).not.toBe("CANCELED");
			expect(await canceledEvents(row.payment_intent_id)).toBe(0);

			await app.database.pool.query(
				"update x402_payments set claimed_until = $2 where id = $1",
				[row.id, new Date(Date.now() - 60_000)],
			);
			await sweepLapsed();
			expect((await rowFor(nonce))[0]).toMatchObject({
				status: "VOIDED",
				claimed_until: null,
			});
			expect(await statusesFor(row)).toEqual({
				attempt: "FAILED",
				intent: "CANCELED",
			});
			expect(await canceledEvents(row.payment_intent_id)).toBe(1);

			const settled = await paymentState(row);
			await sweepLapsed();
			expect(await paymentState(row)).toEqual(settled);
			await assertMoneyInvariants();
		}, 120_000);

		test("the lapsed sweep never voids a payment whose transfer landed on chain, even before Senly records a receipt for it (#2024)", async () => {
			twin.faults.answer = "timeout";
			twin.faults.broadcast = "held";
			const { nonce, header } = await sign(nowSeconds() + 90);
			expect((await present(protect(), header)).status).toBe(503);
			const [row] = await rowFor(nonce);
			expect(
				await expireAttempt(row!.attempt_id, { validityPassed: false }),
			).toMatchObject({ status: "expired" });
			expect(await twin.broadcastHeld()).toHaveLength(1);
			await recordedLongAgo(row!.attempt_id);

			const swept = await sweepLapsed();
			expect(swept.used_unreceipted).toBeGreaterThanOrEqual(1);
			const warning = logLines.find(
				(line) =>
					line.includes("x402.authorization_used_without_receipt") &&
					line.includes(row!.id),
			);
			expect(warning).toContain(row!.payment_intent_id);
			expect(warning).toContain(network.id);
			expect((await rowFor(nonce))[0]).toMatchObject({
				status: "UNCONFIRMED",
				send_status: "outcome_unknown",
			});
			expect((await statusesFor(row!)).intent).not.toBe("CANCELED");
			expect(await canceledEvents(row!.payment_intent_id)).toBe(0);
			await assertMoneyInvariants();
		}, 120_000);

		test("the lapsed sweep reads an unreadable network's chain once per run, skips its other payments, and voids them once the chain reads again (#2024)", async () => {
			const first = await lapsedPayment();
			const second = await lapsedPayment();
			const reads = { count: 0 };
			const unreadable = {
				...context,
				paymentRegistry: unreadableRegistry(reads),
			};

			const skipped = await sweepLapsed(unreadable);
			expect(reads.count).toBe(1);
			expect(skipped.unavailable).toBe(1);
			expect(skipped.skipped).toBeGreaterThanOrEqual(1);
			await sweepLapsed(unreadable);
			expect(reads.count).toBe(2);
			for (const { nonce, row } of [first, second]) {
				expect((await rowFor(nonce))[0]?.status).toBe("VERIFIED");
				expect(await canceledEvents(row.payment_intent_id)).toBe(0);
			}

			await sweepLapsed();
			for (const { nonce, row } of [first, second]) {
				expect((await rowFor(nonce))[0]?.status).toBe("VOIDED");
				expect(await statusesFor(row)).toEqual({
					attempt: "FAILED",
					intent: "CANCELED",
				});
				expect(await canceledEvents(row.payment_intent_id)).toBe(1);
			}
		}, 120_000);

		test("the lapsed sweep handles one page per run and resumes after the last row it handled (#2024)", async () => {
			const first = await lapsedPayment();
			const second = await lapsedPayment();
			const voidedCount = async () =>
				(
					await Promise.all(
						[first, second].map(async ({ nonce }) => (await rowFor(nonce))[0]),
					)
				).filter((row) => row?.status === "VOIDED").length;

			const run = await sweepLapsed(context, 1);
			expect(run.due).toBe(1);
			expect(await voidedCount()).toBeLessThanOrEqual(1);
			let runs = 1;
			for (;;) {
				const next = await sweepLapsed(context, 1);
				expect(next.due).toBeLessThanOrEqual(1);
				runs += 1;
				if (next.due === 0) break;
			}
			expect(runs).toBeGreaterThanOrEqual(3);
			expect(await voidedCount()).toBe(2);
		}, 120_000);

		test("a void keeps the payment intent open while another attempt on it is live (#2024)", async () => {
			const { nonce, row } = await lapsedPayment();
			const otherAttemptId = randomUUID();
			await app.database.pool.query(
				`insert into payment_attempts
				 select (jsonb_populate_record(
				   null::payment_attempts,
				   to_jsonb(a) || jsonb_build_object(
				     'id', $2::uuid, 'status', 'PENDING', 'provider_reference', null,
				     'created_at', now(), 'updated_at', now()))).*
				   from payment_attempts a where a.id = $1`,
				[row.attempt_id, otherAttemptId],
			);
			await app.database.pool.query(
				"update payment_intents set status = 'PROCESSING' where id = $1",
				[row.payment_intent_id],
			);

			await sweepLapsed();
			expect((await rowFor(nonce))[0]?.status).toBe("VOIDED");
			expect(await statusesFor(row)).toEqual({
				attempt: "FAILED",
				intent: "PROCESSING",
			});
			expect(
				(await app.context.internalAdapter.findPaymentAttempt(otherAttemptId))
					?.status,
			).toBe("PENDING");
			expect(await canceledEvents(row.payment_intent_id)).toBe(0);
		}, 120_000);

		test("a replayed delivered payload answers 409 and runs no handler", async () => {
			const { header } = await sign(nowSeconds() + 90);
			expect((await present(protect(), header)).status).toBe(200);
			const handledBefore = handled.count;
			const settles = twin.calls.settle;
			const replay = await present(protect(), header);
			expect(replay.status).toBe(409);
			expect((await errorOf(replay)).code).toBe("X402_PAYMENT_ALREADY_USED");
			expect(handled.count).toBe(handledBefore);
			expect(twin.calls.settle).toBe(settles);
			await assertMoneyInvariants();
		}, 120_000);

		test("a known authorization presented after validBefore skips the window check, reaches the claim and delivers, never X402_PAYMENT_INVALID", async () => {
			twin.faults.answer = "settlement_pending";
			twin.faults.broadcast = "held";
			const { nonce, header, expired } = await sign(nowSeconds() + 90);
			const handledBefore = handled.count;
			const first = await present(protect(), header);
			expect(first.status).toBe(503);
			const [pending] = await rowFor(nonce);
			expect(pending).toMatchObject({
				status: "UNCONFIRMED",
				send_status: "answered",
			});
			const [transaction] = await twin.broadcastHeld();
			expect(pending!.facilitator_transaction).toBe(transaction);
			const settles = twin.calls.settle;
			const late = await present(protect(), expired);
			expect(late.status).not.toBe(400);
			expect(late.status).toBe(200);
			expect(handled.count).toBe(handledBefore + 2);
			expect(twin.calls.settle).toBe(settles);
			expect((await rowFor(nonce))[0]?.status).toBe("DELIVERED");

			const again = await present(protect(), expired);
			expect(again.status).toBe(409);
			expect((await errorOf(again)).code).toBe("X402_PAYMENT_ALREADY_USED");

			expect(await verifyDetected(transaction!)).toMatchObject({
				status: "final",
				matched: true,
			});
			expect(await legsFor(pending!.payment_intent_id)).toEqual([
				["PROVIDER_CLEARING", "DEBIT", PRICE_MINOR, "USD"],
				["REVENUE", "CREDIT", PRICE_MINOR, "USD"],
			]);
			await assertMoneyInvariants();
		}, 120_000);

		test("a transfer the facilitator broadcasts after the attempt was voided moves the row to UNDELIVERED and credits CREDITS_LIABILITY", async () => {
			twin.faults.answer = "rejected";
			twin.faults.broadcast = "held";
			const { nonce, header } = await sign(nowSeconds() + 90);
			const rejected = await present(protect(), header);
			expect(rejected.status).toBe(402);
			expect((await errorOf(rejected)).code).toBe("X402_PAYMENT_REJECTED");
			const [row] = await rowFor(nonce);
			expect(row?.status).toBe("VOIDED");
			expect(
				await app.context.internalAdapter.findPaymentIntentById(
					row!.payment_intent_id,
				),
			).toMatchObject({ status: "CANCELED" });
			expect(await canceledEvents(row!.payment_intent_id)).toBe(1);

			const [transaction] = await twin.broadcastHeld();
			expect(await observeLanded(transaction!)).toMatchObject({
				status: "final",
				matched: true,
			});
			expect((await rowFor(nonce))[0]?.status).toBe("UNDELIVERED");
			expect(await legsFor(row!.payment_intent_id)).toEqual([
				["PROVIDER_CLEARING", "DEBIT", PRICE_MINOR, "USD"],
				["CREDITS_LIABILITY", "CREDIT", PRICE_MINOR, "USD"],
			]);
			const retried = await present(protect(), header);
			expect(retried.status).toBe(409);
			await assertMoneyInvariants();
		}, 120_000);

		test("five concurrent presentations of one authorization give one row, one /settle and one handler run", async () => {
			const { nonce, header } = await sign(nowSeconds() + 90);
			const handledBefore = handled.count;
			const settles = twin.calls.settle;
			const responses = await Promise.all(
				Array.from({ length: 5 }, () => present(protect(), header)),
			);
			expect(responses.filter(({ status }) => status === 200)).toHaveLength(1);
			expect(handled.count).toBe(handledBefore + 1);
			expect(twin.calls.settle).toBe(settles + 1);
			expect(await rowFor(nonce)).toHaveLength(1);
			await assertMoneyInvariants();
		}, 120_000);

		test("an agent whose policy has no USD ceiling is refused before /verify", async () => {
			const kesOnly =
				await app.context.internalAdapter.createAgentAuthorizationPolicy(
					agentAuthorizationPolicyCreateRequestSchema.parse({
						agent_identity_id: identityId,
						name: "Shillings only",
						limits: [{ currency: Currency.KES, max_amount: 150_000 }],
						allowed_providers: ["EVM"],
					}),
				);
			const { nonce, header } = await sign(nowSeconds() + 90);
			const verifies = twin.calls.verify;
			const response = await present(protect({ policy: kesOnly.id }), header);
			expect(response.status).toBe(403);
			expect((await errorOf(response)).code).toBe(
				"AGENT_CURRENCY_NOT_AUTHORIZED",
			);
			expect(twin.calls.verify).toBe(verifies);
			expect(await rowFor(nonce)).toEqual([]);
			await assertMoneyInvariants();
		}, 120_000);

		test("with the facilitator down the handler never runs and no row is written", async () => {
			twin.faults.down = true;
			const { nonce, header } = await sign(nowSeconds() + 90);
			const handledBefore = handled.count;
			const verifies = twin.calls.verify;
			const response = await present(protect(), header);
			expect(response.status).toBe(503);
			expect(await errorOf(response)).toMatchObject({
				code: "PAYMENT_NETWORK_UNAVAILABLE",
				context: { code: "X402_FACILITATOR_UNAVAILABLE" },
			});
			expect(twin.calls.verify).toBe(verifies + 1);
			expect(handled.count).toBe(handledBefore);
			expect(await rowFor(nonce)).toEqual([]);
			await assertMoneyInvariants();
		}, 120_000);

		test("no signature from any case appears in any row, log line or event", async () => {
			expect(signatures.length).toBeGreaterThan(5);
			const { pool } = app.database;
			const tables = (
				await pool.query<{ table_name: string }>(
					`select table_name from information_schema.tables
					  where table_schema = current_schema() and table_type = 'BASE TABLE'`,
				)
			).rows.map(({ table_name }) => table_name);
			expect(tables).toEqual(
				expect.arrayContaining(["x402_payments", "events", "payment_receipts"]),
			);
			const dumps = await Promise.all(
				tables.map(
					async (table) =>
						(
							await pool.query<{ dump: string | null }>(
								`select string_agg(lower(to_jsonb(t)::text), '') as dump from "${table}" t`,
							)
						).rows[0]?.dump ?? "",
				),
			);
			expect(logLines.length).toBeGreaterThan(0);
			const haystack = [...dumps, ...logLines].join("\n").toLowerCase();
			for (const signature of signatures) {
				const r = signature.slice(2, 66).toLowerCase();
				const s = signature.slice(66, 130).toLowerCase();
				expect(haystack.includes(r)).toBe(false);
				expect(haystack.includes(s)).toBe(false);
			}
			await assertMoneyInvariants();
		}, 120_000);
	},
);
