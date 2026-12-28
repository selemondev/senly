import { randomBytes, randomUUID } from "node:crypto";

import {
	createEvmAdapter,
	EVM_NETWORKS,
	type ViemModule,
} from "@senly/provider/stablecoins";
import { STABLECOIN_CATALOG } from "@senly/provider/stablecoins/catalog";
import { Currency, Price, Product } from "@senly/shared";
import { encodeFunctionData, parseAbi, parseSignature, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import * as z from "zod";

import { addPrefix, stripPrefix } from "@/core/db/utils";
import type {
	LookupResult,
	PaymentProviderAdapter,
} from "@/core/payments/contract";
import { ProviderRegistry } from "@/core/payments/provider-registry";
import type {
	X402Facilitator,
	X402FacilitatorRequest,
} from "@/core/payments/x402/facilitator";
import { X402_HEALTH_PROVIDER } from "@/core/payments/x402/network-health";
import {
	createX402Protect,
	type X402ProtectOptions,
} from "@/core/payments/x402/protect";
import { loadCatalogPeer } from "@/core/providers/catalog";
import { handleReceiptVerify } from "@/core/queue/workers/neutral-receipts";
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

const PAYER_KEY: Hex =
	"0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a";
const RESOURCE = "https://api.example.com/v1/market-data/quote";
const FIXTURE_TOKEN_DOMAIN = { name: "USD Coin", version: "2" } as const;

const TOKEN_ABI = parseAbi([
	"function mint(address to, uint256 value)",
	"function transferWithAuthorization(address from, address to, uint256 value, uint256 validAfter, uint256 validBefore, bytes32 nonce, uint8 v, bytes32 r, bytes32 s)",
]);

const requirementsSchema = z.object({
	scheme: z.literal("exact"),
	network: z.string(),
	amount: z.string(),
	asset: z.string(),
	payTo: z.string(),
	maxTimeoutSeconds: z.number(),
	extra: z.object({ name: z.string(), version: z.string() }),
});

const paymentRequiredSchema = z.object({
	x402Version: z.literal(2),
	resource: z.object({ url: z.string() }),
	accepts: z.array(requirementsSchema).min(1),
});

const envelopeSchema = z.object({
	error: z.object({
		code: z.string(),
		status: z.number(),
		context: z.object({ reason: z.string().nullable().optional() }).optional(),
	}),
});

const settleResponseSchema = z.object({
	success: z.literal(true),
	transaction: z.string(),
	network: z.string(),
	payer: z.string(),
});

const decodeHeader = <S extends z.ZodType>(schema: S, value: string | null) =>
	schema.parse(JSON.parse(Buffer.from(value ?? "", "base64").toString("utf8")));

const unavailable = anvilUnavailableReason() ?? testClockUnavailable();

describe.skipIf(unavailable !== null)(
	"senly.x402.protect on Anvil with a stub facilitator",
	() => {
		const network = EVM_NETWORKS.find(({ id }) => id === "base-sepolia")!;
		const usdc = network.assets.find(
			(asset) => asset.symbol === "USDC" && asset.x402 !== undefined,
		)!;
		const payer = privateKeyToAccount(PAYER_KEY);
		const receiving = ANVIL_DEFAULT_RECIPIENT.toLowerCase();
		let anvil: AnvilHarness;
		let app: TestClockApp;
		let context: PaymentContext;
		let registry: ProviderRegistry;
		let customerId: string;
		let identityId: string;
		let policyId: string;
		let priceId: string;
		type FacilitatorMode = {
			valid: boolean;
			settle: "chain" | "made_up" | "other_transfer" | "rejected" | "pending";
			onSettle: (() => Promise<void>) | null;
		};
		let accepted: z.infer<typeof requirementsSchema>;

		const lookups = { pending: false, hidden: false };
		const facilitatorMode: FacilitatorMode = {
			valid: true,
			settle: "chain",
			onSettle: null,
		};
		const calls = { verify: 0, settle: 0 };

		const send = async (data: Hex): Promise<string> =>
			(
				await anvil.rpc<string>("eth_sendTransaction", [
					{
						from: ANVIL_DEFAULT_SENDER,
						to: usdc.address,
						data,
						gas: "0x100000",
					},
				])
			).toLowerCase();

		const submit = async (request: X402FacilitatorRequest) => {
			const { authorization, signature } = request.paymentPayload.payload;
			const { v, r, s } = parseSignature(`0x${signature.slice(2)}`);
			const transaction = await send(
				encodeFunctionData({
					abi: TOKEN_ABI,
					functionName: "transferWithAuthorization",
					args: [
						`0x${authorization.from.slice(2)}`,
						`0x${authorization.to.slice(2)}`,
						BigInt(authorization.value),
						BigInt(authorization.validAfter),
						BigInt(authorization.validBefore),
						`0x${authorization.nonce.slice(2)}`,
						Number(v),
						r,
						s,
					],
				}),
			);
			await anvil.mine(3);
			return transaction;
		};

		const facilitator: X402Facilitator = {
			origin: "https://facilitator.example.com",
			breaker: { name: "x402:facilitator", opened: false },
			supported: async () => ({
				ok: true,
				value: [{ x402Version: 2, scheme: "exact", network: "eip155:84532" }],
			}),
			verify: async (request) => {
				calls.verify += 1;
				return {
					ok: true,
					value: {
						isValid: facilitatorMode.valid,
						invalidReason: facilitatorMode.valid ? null : "invalid_signature",
						payer: request.paymentPayload.payload.authorization.from,
					},
				};
			},
			settle: async (request) => {
				calls.settle += 1;
				await facilitatorMode.onSettle?.();
				if (facilitatorMode.settle === "rejected") {
					return {
						ok: true,
						value: {
							success: false,
							errorReason: "invalid_exact_evm_payload_signature",
							payer: request.paymentPayload.payload.authorization.from,
							transaction: "",
							network: request.paymentRequirements.network,
							amount: null,
						},
					};
				}
				const real = await submit(request);
				if (facilitatorMode.settle === "pending") {
					return {
						ok: true,
						value: {
							success: false,
							errorReason: "settlement_pending",
							payer: request.paymentPayload.payload.authorization.from,
							transaction: real,
							network: request.paymentRequirements.network,
							amount: null,
						},
					};
				}
				const transaction =
					facilitatorMode.settle === "chain"
						? real
						: facilitatorMode.settle === "made_up"
							? `0x${randomBytes(32).toString("hex")}`
							: await send(
									encodeFunctionData({
										abi: TOKEN_ABI,
										functionName: "mint",
										args: [`0x${receiving.slice(2)}`, BigInt(accepted.amount)],
									}),
								);
				return {
					ok: true,
					value: {
						success: true,
						errorReason: null,
						payer: request.paymentPayload.payload.authorization.from,
						transaction,
						network: request.paymentRequirements.network,
						amount: request.paymentRequirements.amount,
					},
				};
			},
			shutdown: () => undefined,
		};

		const handled = { count: 0 };
		const protect = (
			overrides: Partial<X402ProtectOptions> & {
				policy?: string;
				facilitator?: X402Facilitator | null;
				internalAdapter?: PaymentContext["internalAdapter"];
			} = {},
		) =>
			createX402Protect(
				async () => ({
					...context,
					internalAdapter: overrides.internalAdapter ?? context.internalAdapter,
					x402Facilitator:
						overrides.facilitator === undefined
							? facilitator
							: overrides.facilitator,
				}),
				{
					price: overrides.price ?? priceId,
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

		const sign = async (window: {
			validBefore: number;
			validAfter?: number;
			identifier?: string;
		}) => {
			const nonce: Hex = `0x${randomBytes(32).toString("hex")}`;
			const message = {
				from: payer.address,
				to: `0x${accepted.payTo.slice(2)}`,
				value: BigInt(accepted.amount),
				validAfter: BigInt(window.validAfter ?? 0),
				validBefore: BigInt(window.validBefore),
				nonce,
			} as const;
			const signature = await payer.signTypedData({
				domain: {
					...FIXTURE_TOKEN_DOMAIN,
					chainId: network.chainId,
					verifyingContract: `0x${accepted.asset.slice(2)}`,
				},
				types: {
					TransferWithAuthorization: [
						{ name: "from", type: "address" },
						{ name: "to", type: "address" },
						{ name: "value", type: "uint256" },
						{ name: "validAfter", type: "uint256" },
						{ name: "validBefore", type: "uint256" },
						{ name: "nonce", type: "bytes32" },
					],
				},
				primaryType: "TransferWithAuthorization",
				message,
			});
			const payload = {
				x402Version: 2,
				resource: { url: RESOURCE },
				accepted,
				payload: {
					signature,
					authorization: {
						from: message.from,
						to: message.to,
						value: message.value.toString(),
						validAfter: message.validAfter.toString(),
						validBefore: message.validBefore.toString(),
						nonce,
					},
				},
			};
			const presented =
				window.identifier === undefined
					? payload
					: {
							...payload,
							extensions: {
								"payment-identifier": {
									info: { required: false, id: window.identifier },
									schema: {},
								},
							},
						};
			return {
				nonce,
				header: Buffer.from(JSON.stringify(presented)).toString("base64"),
				expired: Buffer.from(
					JSON.stringify({
						...presented,
						payload: {
							...payload.payload,
							authorization: {
								...payload.payload.authorization,
								validBefore: "1000",
							},
						},
					}),
				).toString("base64"),
			};
		};

		const nowSeconds = () => Math.floor(Date.now() / 1000);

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

		const codeOf = async (response: Response) =>
			envelopeSchema.parse(await response.json()).error.code;

		const reasonOf = async (response: Response) =>
			envelopeSchema.parse(await response.json()).error.context?.reason;

		const rowFor = async (nonce: string) =>
			(
				await app.database.pool.query<{
					id: string;
					status: string;
					payment_intent_id: string;
					attempt_id: string;
					claimed_until: Date | null;
					send_status: string;
					facilitator_transaction: string | null;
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

		beforeAll(async () => {
			anvil = await createAnvilHarness({ chainId: network.chainId });
			await anvil.rpc("anvil_setCode", [
				usdc.address,
				EIP3009_TOKEN_RUNTIME_BYTECODE,
			]);
			await send(
				encodeFunctionData({
					abi: TOKEN_ABI,
					functionName: "mint",
					args: [payer.address, 100_000_000n],
				}),
			);
			await anvil.mine(3);
			app = await createTestClockApp();
			// SAFETY: loadCatalogPeer("evm") returns the installed viem module matching ViemModule.
			const viem = (await loadCatalogPeer(
				"evm",
				STABLECOIN_CATALOG,
			)) as ViemModule;
			const evm = createEvmAdapter({
				viem,
				networks: [
					{
						network,
						receivingAccount: receiving,
						rpcUrls: [anvil.rpcUrl],
						assets: [usdc],
					},
				],
			});
			const collect = evm.collect!;
			const adapter: PaymentProviderAdapter = {
				...evm,
				collect: {
					...collect,
					lookup: async (input, signal): Promise<LookupResult> => {
						const result = await collect.lookup(input, signal);
						if (lookups.hidden) return { status: "not_found" };
						if (!lookups.pending || result.status !== "final") return result;
						return {
							status: "pending",
							transfers: result.transfers.map((transfer) => ({
								...transfer,
								trust: "seen" as const,
							})),
						};
					},
				},
			};
			registry = new ProviderRegistry().register(adapter);
			context = {
				...app.context,
				paymentRegistry: registry,
				internalQueues: undefined,
			};
			const { internalAdapter } = app.context;
			await internalAdapter.recordProviderNetworkHealth({
				provider: X402_HEALTH_PROVIDER,
				network: "eip155:84532",
				outcome: "passed",
				code: null,
				checkedAt: new Date(),
			});
			customerId = (
				await internalAdapter.createCustomer({
					email: `x402-protect-${randomUUID()}@example.com`,
					first_name: "Agent",
				})
			).id;
			const identity = await internalAdapter.createAgentIdentity({
				name: "Market data agent",
			});
			identityId = identity.id;
			policyId = (
				await internalAdapter.createAgentAuthorizationPolicy(
					agentAuthorizationPolicyCreateRequestSchema.parse({
						agent_identity_id: identity.id,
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
						unit_amount: 5,
						currency: Currency.USD,
						type: Price.ONE_TIME,
					}),
				)
			).id;
			const unpaid = await present(protect());
			expect(unpaid.status, await unpaid.clone().text()).toBe(402);
			const first = decodeHeader(
				paymentRequiredSchema,
				unpaid.headers.get("PAYMENT-REQUIRED"),
			).accepts[0];
			if (!first)
				throw new Error("402 response listed no accepted requirements");
			accepted = first;
		}, 300_000);

		afterAll(async () => {
			await app?.teardown();
			await anvil?.teardown();
		}, 60_000);

		test("an unpaid request answers 402 with v2 requirements for USD 0.05 and writes no row", async () => {
			const before = await x402Rows();
			const response = await present(protect());
			expect(response.status).toBe(402);
			expect(await codeOf(response)).toBe("X402_PAYMENT_REQUIRED");
			const required = decodeHeader(
				paymentRequiredSchema,
				response.headers.get("PAYMENT-REQUIRED"),
			);
			expect(required.resource.url).toBe(RESOURCE);
			expect(required.accepts).toEqual([
				expect.objectContaining({
					scheme: "exact",
					network: "eip155:84532",
					amount: "50000",
					payTo: receiving,
				}),
			]);
			expect(await x402Rows()).toBe(before);
		});

		test("a paid USD 0.05 request produces one intent, one attempt, one receipt and one capture of USD 0.05", async () => {
			const { nonce, header } = await sign({ validBefore: nowSeconds() + 90 });
			const handledBefore = handled.count;
			const response = await present(protect(), header);
			expect(response.status).toBe(200);
			expect(await response.json()).toEqual({ quote: 101.25 });
			expect(handled.count).toBe(handledBefore + 1);
			const settled = decodeHeader(
				settleResponseSchema,
				response.headers.get("PAYMENT-RESPONSE"),
			);
			const [row] = await rowFor(nonce);
			expect(row).toMatchObject({
				status: "DELIVERED",
				send_status: "answered",
				facilitator_transaction: settled.transaction,
				claimed_until: null,
			});
			const intentId = addPrefix("payment_intents", row!.payment_intent_id);
			const attempts =
				await app.context.internalAdapter.listPaymentAttemptsForIntent(
					intentId,
				);
			expect(attempts).toHaveLength(1);
			const receipts = (
				await app.database.pool.query<{ id: string; status: string }>(
					"select id, status from payment_receipts where provider_transaction_id like $1",
					[`${settled.transaction}%`],
				)
			).rows;
			expect(receipts).toHaveLength(1);
			expect(receipts[0]!.status).toBe("DETECTED");

			const verified = await handleReceiptVerify(
				{
					receipt_id: receipts[0]!.id,
					network: network.id,
					flow: "PAYER_TRANSFER",
				},
				{
					context,
					adapter: app.context.adapter,
					internalAdapter: app.context.internalAdapter,
					queues: app.context.internalQueues,
					apiVersion: DEFAULT_VERSION,
				},
			);
			expect(verified).toMatchObject({ status: "final", matched: true });
			const intent =
				await app.context.internalAdapter.findPaymentIntentById(intentId);
			expect(intent).toMatchObject({
				status: "SUCCEEDED",
				amount: 5,
				currency: "USD",
			});
			const legs = (
				await app.database.pool.query<{
					account: string;
					direction: string;
					amount: string;
				}>(
					"select account, direction, amount::text as amount from ledger_entries where source_type = 'payment_intent' and source_id = $1 order by account",
					[stripPrefix(intentId)],
				)
			).rows;
			expect(legs).toEqual([
				{ account: "PROVIDER_CLEARING", direction: "DEBIT", amount: "5" },
				{ account: "REVENUE", direction: "CREDIT", amount: "5" },
			]);
			expect(await app.ledgerViolations()).toEqual([]);

			const replay = await present(protect(), header);
			expect(replay.status).toBe(409);
			expect(await codeOf(replay)).toBe("X402_PAYMENT_ALREADY_USED");
		}, 120_000);

		test("a delivered payload presented after its window answers 409, never X402_PAYMENT_INVALID", async () => {
			const { header, expired } = await sign({
				validBefore: nowSeconds() + 90,
			});
			expect((await present(protect(), header)).status).toBe(200);
			const late = await present(protect(), expired);
			expect(late.status).toBe(409);
			expect(await codeOf(late)).toBe("X402_PAYMENT_ALREADY_USED");
		}, 120_000);

		test("a made-up /settle transaction answers 503 and discards the output, and a retry that confirms nothing does not rerun the handler", async () => {
			facilitatorMode.settle = "made_up";
			try {
				const { nonce, header, expired } = await sign({
					validBefore: nowSeconds() + 90,
				});
				const handledBefore = handled.count;
				const first = await present(protect(), header);
				expect(first.status).toBe(503);
				expect(await codeOf(first)).toBe("X402_SETTLEMENT_UNCONFIRMED");
				expect(handled.count).toBe(handledBefore + 1);
				expect((await rowFor(nonce))[0]).toMatchObject({
					status: "UNCONFIRMED",
				});

				const settlesBefore = calls.settle;
				const retried = await present(protect(), expired);
				expect(retried.status).toBe(503);
				expect(await reasonOf(retried)).toBe("not_detected");
				expect(handled.count).toBe(handledBefore + 1);
				expect(calls.settle).toBe(settlesBefore);
			} finally {
				facilitatorMode.settle = "chain";
			}
		}, 120_000);

		test("after a lookup that found nothing, a retry of the same payload looks the transfer up first and delivers once", async () => {
			const { nonce, header } = await sign({ validBefore: nowSeconds() + 90 });
			const handledBefore = handled.count;
			lookups.hidden = true;
			try {
				const first = await present(protect(), header);
				expect(first.status).toBe(503);
				expect((await rowFor(nonce))[0]).toMatchObject({
					status: "UNCONFIRMED",
					send_status: "answered",
				});
			} finally {
				lookups.hidden = false;
			}
			const settlesBefore = calls.settle;
			const retried = await present(protect(), header);
			expect(retried.status).toBe(200);
			expect(calls.settle).toBe(settlesBefore);
			expect(handled.count).toBe(handledBefore + 2);
			expect((await rowFor(nonce))[0]?.status).toBe("DELIVERED");
		}, 120_000);

		test("/settle answering success false closes the payment, answers 402 and never reruns the handler", async () => {
			facilitatorMode.settle = "rejected";
			try {
				const { nonce, header } = await sign({
					validBefore: nowSeconds() + 90,
				});
				const handledBefore = handled.count;
				const response = await present(protect(), header);
				expect(response.status).toBe(402);
				expect(response.headers.get("PAYMENT-REQUIRED")).not.toBeNull();
				expect(await codeOf(response)).toBe("X402_PAYMENT_REJECTED");
				const [row] = await rowFor(nonce);
				expect(row?.status).toBe("VOIDED");
				expect(
					await app.context.internalAdapter.findPaymentIntentById(
						addPrefix("payment_intents", row!.payment_intent_id),
					),
				).toMatchObject({ status: "CANCELED" });
				const retried = await present(protect(), header);
				expect(retried.status).toBe(409);
				expect(await codeOf(retried)).toBe("X402_PAYMENT_ALREADY_USED");
				expect(handled.count).toBe(handledBefore + 1);
			} finally {
				facilitatorMode.settle = "chain";
			}
		}, 120_000);

		test("/settle answering settlement_pending with a landed transfer is not voided, and a retry delivers once", async () => {
			facilitatorMode.settle = "pending";
			lookups.hidden = true;
			const { nonce, header } = await sign({ validBefore: nowSeconds() + 90 });
			const handledBefore = handled.count;
			try {
				const first = await present(protect(), header);
				expect(first.status).toBe(503);
				expect((await rowFor(nonce))[0]).toMatchObject({
					status: "UNCONFIRMED",
					send_status: "answered",
				});
			} finally {
				facilitatorMode.settle = "chain";
				lookups.hidden = false;
			}
			const settlesBefore = calls.settle;
			const retried = await present(protect(), header);
			expect(retried.status).toBe(200);
			expect(calls.settle).toBe(settlesBefore);
			expect(handled.count).toBe(handledBefore + 2);
			expect((await rowFor(nonce))[0]?.status).toBe("DELIVERED");
		}, 120_000);

		test("a lookup that throws after /settle leaves the payment UNCONFIRMED with its transaction", async () => {
			const failing: PaymentContext["internalAdapter"] = {
				...context.internalAdapter,
				createPaymentReceipt: async () => {
					throw new Error("receipt unique key race");
				},
			};
			const { nonce, header } = await sign({ validBefore: nowSeconds() + 90 });
			const response = await present(
				protect({ internalAdapter: failing }),
				header,
			);
			expect(response.status).toBe(503);
			expect(await reasonOf(response)).toBe("not_detected");
			const [row] = await rowFor(nonce);
			expect(row).toMatchObject({ status: "UNCONFIRMED", claimed_until: null });
			expect(row?.facilitator_transaction).toMatch(/^0x[0-9a-f]{64}$/);
		}, 120_000);

		test("a reused payment identifier with a fresh authorization answers 409 X402_PAYMENT_IDENTIFIER_REUSE and never settles", async () => {
			const identifier = `pay_${randomBytes(12).toString("hex")}`;
			const first = await sign({ validBefore: nowSeconds() + 90, identifier });
			const refused = await present(
				protect({ handler: async () => new Response("bad", { status: 400 }) }),
				first.header,
			);
			expect(refused.status).toBe(400);
			const second = await sign({ validBefore: nowSeconds() + 90, identifier });
			const settlesBefore = calls.settle;
			const handledBefore = handled.count;
			const reused = await present(protect(), second.header);
			expect(reused.status).toBe(409);
			expect(await codeOf(reused)).toBe("X402_PAYMENT_IDENTIFIER_REUSE");
			expect(calls.settle).toBe(settlesBefore);
			expect(handled.count).toBe(handledBefore);
			expect(await rowFor(second.nonce)).toEqual([]);
		}, 120_000);

		test("a lookup that stays pending with a seen transfer not bound to the payment answers 503 and does not deliver", async () => {
			facilitatorMode.settle = "other_transfer";
			lookups.pending = true;
			try {
				const { nonce, header } = await sign({
					validBefore: nowSeconds() + 90,
				});
				const response = await present(protect(), header);
				expect(response.status).toBe(503);
				expect(await codeOf(response)).toBe("X402_SETTLEMENT_UNCONFIRMED");
				const [row] = await rowFor(nonce);
				expect(row?.status).toBe("UNCONFIRMED");
				const seen = (
					await app.database.pool.query<{ status: string }>(
						"select status from payment_receipts where provider_transaction_id like $1",
						[`${row!.facilitator_transaction}%`],
					)
				).rows;
				expect(seen.map(({ status }) => status)).toEqual(["DETECTED"]);
			} finally {
				facilitatorMode.settle = "chain";
				lookups.pending = false;
			}
		}, 120_000);

		test("a pending lookup with a seen transfer bound by the payment's key delivers on DETECTED", async () => {
			lookups.pending = true;
			try {
				const { nonce, header } = await sign({
					validBefore: nowSeconds() + 90,
				});
				const response = await present(protect(), header);
				expect(response.status).toBe(200);
				expect((await rowFor(nonce))[0]?.status).toBe("DELIVERED");
			} finally {
				lookups.pending = false;
			}
		}, 120_000);

		test("a handler that answers 500 triggers no /settle and the buyer is not charged", async () => {
			const { nonce, header, expired } = await sign({
				validBefore: nowSeconds() + 90,
			});
			const settlesBefore = calls.settle;
			const response = await present(
				protect({ handler: async () => new Response("boom", { status: 500 }) }),
				header,
			);
			expect(response.status).toBe(500);
			expect(calls.settle).toBe(settlesBefore);
			expect((await rowFor(nonce))[0]).toMatchObject({
				status: "VERIFIED",
				send_status: "not_sent",
				claimed_until: null,
			});
			const late = await present(
				protect({ handler: async () => new Response("boom", { status: 500 }) }),
				expired,
			);
			expect(late.status).toBe(503);
			expect(await reasonOf(late)).toBe("handler_deadline");
			expect((await rowFor(nonce))[0]).toMatchObject({
				status: "VERIFIED",
				claimed_until: null,
			});
			expect(
				await registry.adapter("EVM").authorization!.used(
					{
						network: network.id,
						assetId: usdc.id,
						payer: payer.address.toLowerCase(),
						nonce,
					},
					AbortSignal.timeout(30_000),
				),
			).toBe(false);
		}, 120_000);

		test("N parallel presentations of one payload run the handler once", async () => {
			const { nonce, header } = await sign({ validBefore: nowSeconds() + 90 });
			const handledBefore = handled.count;
			const settlesBefore = calls.settle;
			const responses = await Promise.all(
				Array.from({ length: 5 }, () => present(protect(), header)),
			);
			expect(handled.count).toBe(handledBefore + 1);
			expect(calls.settle).toBe(settlesBefore + 1);
			expect(responses.filter(({ status }) => status === 200)).toHaveLength(1);
			expect(await rowFor(nonce)).toHaveLength(1);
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
			const { header } = await sign({ validBefore: nowSeconds() + 90 });
			const verifiesBefore = calls.verify;
			const response = await present(protect({ policy: kesOnly.id }), header);
			expect(response.status).toBe(403);
			expect(await codeOf(response)).toBe("AGENT_CURRENCY_NOT_AUTHORIZED");
			expect(calls.verify).toBe(verifiesBefore);
		}, 120_000);

		test("with no facilitator configured the route answers 503 and writes no row", async () => {
			const before = await x402Rows();
			const { header } = await sign({ validBefore: nowSeconds() + 90 });
			const verifiesBefore = calls.verify;
			for (const route of [protect({ facilitator: null })]) {
				const unpaid = await present(route);
				expect(unpaid.status).toBe(503);
				expect(await codeOf(unpaid)).toBe("PAYMENT_NETWORK_UNAVAILABLE");
				const paid = await present(route, header);
				expect(paid.status).toBe(503);
			}
			expect(calls.verify).toBe(verifiesBefore);
			expect(await x402Rows()).toBe(before);
		}, 120_000);

		test("a payload whose validBefore is more than 120 s away answers X402_PAYMENT_INVALID", async () => {
			const { header } = await sign({ validBefore: nowSeconds() + 600 });
			const response = await present(protect(), header);
			expect(response.status).toBe(400);
			expect(await codeOf(response)).toBe("X402_PAYMENT_INVALID");
		});

		test("a grouped legacy price cannot be charged as a single x402 unit", async () => {
			const product = await app.context.internalAdapter.createProduct(
				productCreateRequestSchema.parse({
					name: `Group ${randomUUID()}`,
					type: Product.SERVICE,
				}),
			);
			const grouped = await app.context.internalAdapter.createPrice(
				priceCreateSchema.parse({
					product_id: product.id,
					unit_amount: 500,
					currency: Currency.USD,
					type: Price.ONE_TIME,
				}),
			);
			await app.database.pool.query(
				"update prices set transform_quantity_divide_by = 100, transform_quantity_round = 'DOWN' where id = $1",
				[stripPrefix(grouped.id)],
			);
			const response = await present(protect({ price: grouped.id }));
			expect(response.status).toBe(400);
			expect(await codeOf(response)).toBe("X402_PRICE_NOT_SUPPORTED");
		});

		test("a recurring price answers X402_PRICE_NOT_SUPPORTED", async () => {
			const product = await app.context.internalAdapter.createProduct(
				productCreateRequestSchema.parse({
					name: `Plan ${randomUUID()}`,
					type: Product.SERVICE,
				}),
			);
			const recurring = await app.context.internalAdapter.createPrice(
				priceCreateSchema.parse({
					product_id: product.id,
					unit_amount: 500,
					currency: Currency.USD,
					type: Price.RECURRING,
					billing_interval: "MONTH",
					billing_interval_count: 1,
				}),
			);
			const response = await present(protect({ price: recurring.id }));
			expect(response.status).toBe(400);
			expect(await codeOf(response)).toBe("X402_PRICE_NOT_SUPPORTED");
		});

		test("the handler gets a signal ending at validBefore − 20 s; an overrun releases the claim, answers 503 and never settles", async () => {
			const { nonce, header } = await sign({ validBefore: nowSeconds() + 23 });
			const settlesBefore = calls.settle;
			let aborted = false;
			const response = await present(
				protect({
					handler: async (_request, { signal }) => {
						const { promise, resolve } = Promise.withResolvers<void>();
						signal.addEventListener("abort", () => {
							aborted = true;
							resolve();
						});
						await promise;
						return Response.json({ late: true });
					},
				}),
				header,
			);
			expect(response.status).toBe(503);
			expect(await codeOf(response)).toBe("X402_SETTLEMENT_UNCONFIRMED");
			expect(aborted).toBe(true);
			expect(calls.settle).toBe(settlesBefore);
			expect((await rowFor(nonce))[0]).toMatchObject({
				status: "VERIFIED",
				claimed_until: null,
			});
		}, 60_000);

		test("a second presentation during a slow handler does not start a second handler, and REQUEST_SETTLE renews the claim by 30 s", async () => {
			const { nonce, header } = await sign({ validBefore: nowSeconds() + 90 });
			const started = Promise.withResolvers<void>();
			const finish = Promise.withResolvers<void>();
			let runs = 0;
			const slow = protect({
				handler: async () => {
					runs += 1;
					started.resolve();
					await finish.promise;
					return Response.json({ slow: true });
				},
			});
			let renewed: { status: string; claimed_until: Date | null } | undefined;
			facilitatorMode.onSettle = async () => {
				renewed = (await rowFor(nonce))[0];
			};
			try {
				const first = present(slow, header);
				await started.promise;
				const second = await present(slow, header);
				expect(second.status).toBe(503);
				expect(await codeOf(second)).toBe("X402_SETTLEMENT_UNCONFIRMED");
				const settleRequestedAt = Date.now();
				finish.resolve();
				expect((await first).status).toBe(200);
				expect(runs).toBe(1);
				expect(renewed?.status).toBe("SETTLING");
				const extension = renewed!.claimed_until!.getTime() - settleRequestedAt;
				expect(extension).toBeGreaterThan(25_000);
				expect(extension).toBeLessThanOrEqual(31_000);
			} finally {
				facilitatorMode.onSettle = null;
			}
		}, 120_000);
	},
);
