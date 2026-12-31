import { randomUUID } from "node:crypto";

import { authorizationMatchKey } from "@senly/provider";
import { evm } from "@senly/provider/evm";
import { Currency, PaymentIntentStatus, RefundStatus } from "@senly/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { stripPrefix } from "@/core/db/utils";
import {
	paymentCapturedPosting,
	postLedgerGroup,
	refundSettledPosting,
} from "@/core/ledger";
import { postSettledRefund } from "@/core/payments/refund-ledger";
import { handleAttemptExpire } from "@/core/queue/workers/neutral-payment-jobs";
import type { TestClockApp } from "@/test-support/test-clock-harness";
import {
	createTestClockApp,
	testClockUnavailable,
} from "@/test-support/test-clock-harness";
import {
	ASSET,
	eventTypes,
	jobDependencies,
	landTransfer,
	lateTransferAdapter,
	ledgerLegs,
	NETWORK,
	PAYER,
	PRICE_BASE_UNITS,
	PROVIDER,
	RECEIVING,
	randomHash,
} from "@/test-support/x402-late-transfer";

type KeptPayment = {
	id: string;
	status: string;
	kept_at: number | null;
	payer: { type: string; display: string };
};
const MASKED_PAYER = { type: "address", display: "0x2222••••2222" };
type ApiError = { error: { code: string } };

describe.skipIf(testClockUnavailable() !== null)(
	"undelivered x402 payments are held as a liability until refunded or kept",
	() => {
		let app: TestClockApp;
		let customerId: string;

		beforeAll(async () => {
			app = await createTestClockApp({ providers: { evm: evm() } });
			const customer = await app.context.internalAdapter.createCustomer({
				email: `x402-undelivered-${randomUUID()}@example.com`,
				first_name: "Agent",
			});
			customerId = customer.id;
		}, 300_000);

		afterAll(async () => {
			await app?.teardown();
		}, 60_000);

		const x402Payment = async (state: "VERIFIED" | "DELIVERED") => {
			const { internalAdapter } = app.context;
			const intent = await internalAdapter.createPaymentIntent({
				amount: 5,
				currency: Currency.USD,
				customer_id: customerId,
				provider: PROVIDER,
			});
			const attempt = await internalAdapter.createPaymentAttempt({
				payment_intent_id: intent.id,
				provider: PROVIDER,
				network: NETWORK,
				account: RECEIVING,
				flow: "PAYER_TRANSFER",
				status: "PENDING",
				amount: 5,
				currency: Currency.USD,
				asset_id: ASSET,
				asset_symbol: "USDC",
				asset_decimals: 6,
				asset_unit: Currency.USD,
				asset_amount: PRICE_BASE_UNITS,
			});
			const nonce = randomHash();
			const { payment } = await internalAdapter.saveX402Payment({
				verification: { isValid: true },
				provider: PROVIDER,
				payment_intent_id: intent.id,
				attempt_id: attempt.id,
				network: NETWORK,
				asset_id: ASSET,
				payer: PAYER,
				nonce,
				resource_url: "https://api.example.com/v1/market-data/quote",
				method: "GET",
				payment_identifier: null,
				request_fingerprint: "b".repeat(64),
				customer_id: customerId,
			});
			await internalAdapter.updatePaymentIntentStatusIfCurrent(
				intent.id,
				[intent.status],
				{ status: PaymentIntentStatus.PROCESSING },
			);
			if (state === "DELIVERED") {
				const now = new Date();
				await internalAdapter.claimX402Payment(payment.id, {
					now,
					until: new Date(now.getTime() + 30_000),
				});
				await internalAdapter.moveX402Payment(payment.id, {
					type: "REQUEST_SETTLE",
				});
				expect(
					(
						await internalAdapter.moveX402Payment(
							payment.id,
							{ type: "DELIVER" },
							{ claimed_until: null, delivered_at: now },
						)
					)?.status,
				).toBe("DELIVERED");
			}
			return {
				intent,
				attempt,
				payment,
				matchKey: authorizationMatchKey({
					assetId: ASSET,
					payer: PAYER,
					nonce,
				}),
			};
		};

		const statusOf = async (paymentId: string) =>
			(await app.context.internalAdapter.findX402PaymentById(paymentId))
				?.status;

		const keep = (paymentId: string, idempotencyKey: string) =>
			app.request<KeptPayment & ApiError>(
				"POST",
				`/x402_payments/${paymentId}/keep`,
				{ actor: "ops@example.com", note: "The agent got the quote." },
				idempotencyKey,
			);

		const eventPayers = async (paymentId: string) =>
			(
				await app.database.pool.query<{
					type: string;
					data: { x402_payment: { payer: unknown } };
				}>(
					"select type, data from events where object_id in ($1, $2) order by sequence",
					[paymentId, stripPrefix(paymentId)],
				)
			).rows.map((event) => [event.type, event.data.x402_payment.payer]);

		const undeliveredPayment = async () => {
			const created = await x402Payment("VERIFIED");
			const { result } = await landTransfer(
				app,
				created.matchKey,
				PRICE_BASE_UNITS,
			);
			expect(result).toMatchObject({ status: "final", matched: true });
			expect(await statusOf(created.payment.id)).toBe("UNDELIVERED");
			return created;
		};

		it("books a delivered USD 0.05 payment as one capture with no CREDITS_LIABILITY leg", async () => {
			const { intent, payment, matchKey } = await x402Payment("DELIVERED");

			const { result } = await landTransfer(app, matchKey, PRICE_BASE_UNITS);

			expect(result).toMatchObject({ status: "final", matched: true });
			expect(await statusOf(payment.id)).toBe("DELIVERED");
			expect(
				(await app.context.internalAdapter.findPaymentIntentById(intent.id))
					?.status,
			).toBe("SUCCEEDED");
			expect(await ledgerLegs(app, "payment_intent", intent.id)).toEqual([
				["PROVIDER_CLEARING", "DEBIT", 5, "USD"],
				["REVENUE", "CREDIT", 5, "USD"],
			]);
			expect(await eventTypes(app, payment.id)).toEqual([]);
			expect(await app.ledgerViolations()).toEqual([]);
		}, 120_000);

		it("holds an undelivered USD 0.05 payment in CREDITS_LIABILITY and keeps it once", async () => {
			const { intent, payment } = await undeliveredPayment();
			expect(await ledgerLegs(app, "payment_intent", intent.id)).toEqual([
				["PROVIDER_CLEARING", "DEBIT", 5, "USD"],
				["CREDITS_LIABILITY", "CREDIT", 5, "USD"],
			]);
			expect(await eventTypes(app, payment.id)).toEqual([
				"x402_payment.undelivered",
			]);
			expect(await eventPayers(payment.id)).toEqual([
				["x402_payment.undelivered", MASKED_PAYER],
			]);

			const key = randomUUID();
			const kept = await keep(payment.id, key);
			expect(kept.status, JSON.stringify(kept.json)).toBe(200);
			expect(kept.json).toMatchObject({
				id: payment.id,
				object: "x402_payment",
				status: "UNDELIVERED",
				payer: MASKED_PAYER,
			});
			expect(kept.json.kept_at).toEqual(expect.any(Number));

			const replayed = await keep(payment.id, key);
			expect(replayed.status).toBe(200);
			expect(replayed.json).toEqual(kept.json);

			const again = await keep(payment.id, randomUUID());
			expect(again.status).toBe(409);
			expect(again.json.error.code).toBe("X402_PAYMENT_ALREADY_KEPT");

			expect(await ledgerLegs(app, "x402_payment", payment.id)).toEqual([
				["REVENUE", "CREDIT", 5, "USD"],
				["CREDITS_LIABILITY", "DEBIT", 5, "USD"],
			]);
			expect(await app.ledgerViolations()).toEqual([]);
		}, 120_000);

		it("refuses a keep while a refund is pending, and a refund after a keep", async () => {
			const { intent, payment } = await undeliveredPayment();
			const pending = await app.database.internalAdapter.createRefund({
				payment_intent_id: intent.id,
				customer_id: customerId,
				amount: 5,
				currency: Currency.USD,
				provider: PROVIDER,
				idempotency_key: randomUUID(),
			});

			const refused = await keep(payment.id, randomUUID());
			expect(refused.status).toBe(409);
			expect(refused.json.error.code).toBe("X402_PAYMENT_REFUNDED");
			expect(
				(await app.context.internalAdapter.findX402PaymentById(payment.id))
					?.kept_at,
			).toBeNull();
			expect(await ledgerLegs(app, "x402_payment", payment.id)).toEqual([]);

			await app.context.internalAdapter.updateRefundStatusIfCurrent(
				pending.id,
				[RefundStatus.PENDING],
				{ status: RefundStatus.CANCELED, canceled_at: new Date() },
			);
			const kept = await keep(payment.id, randomUUID());
			expect(kept.status, JSON.stringify(kept.json)).toBe(200);

			const refund = await app.request<ApiError>("POST", "/refunds", {
				payment_intent_id: intent.id,
				amount: 5,
			});
			expect(refund.status, JSON.stringify(refund.json)).toBe(409);
			expect(refund.json.error.code).toBe("REFUND_X402_PAYMENT_KEPT");
			expect(await app.ledgerViolations()).toEqual([]);
		}, 120_000);

		it("debits CREDITS_LIABILITY when a refund of an undelivered payment settles", async () => {
			const { intent, payment } = await undeliveredPayment();
			const { internalAdapter } = app.context;
			const created = await app.database.internalAdapter.createRefund({
				payment_intent_id: intent.id,
				customer_id: customerId,
				amount: 5,
				currency: Currency.USD,
				provider: PROVIDER,
				idempotency_key: randomUUID(),
			});
			await internalAdapter.updateRefundStatusIfCurrent(
				created.id,
				[RefundStatus.PENDING],
				{ status: RefundStatus.PROCESSING },
			);
			const succeeded = await internalAdapter.updateRefundStatusIfCurrent(
				created.id,
				[RefundStatus.PROCESSING],
				{ status: RefundStatus.SUCCEEDED, succeeded_at: new Date() },
			);
			expect(succeeded?.status).toBe(RefundStatus.SUCCEEDED);
			await postSettledRefund(
				app.context.adapter,
				internalAdapter,
				succeeded!,
				0,
			);

			expect(await ledgerLegs(app, "refund", created.id)).toEqual([
				["PROVIDER_CLEARING", "CREDIT", 5, "USD"],
				["CREDITS_LIABILITY", "DEBIT", 5, "USD"],
			]);
			const refused = await keep(payment.id, randomUUID());
			expect(refused.json.error.code).toBe("X402_PAYMENT_REFUNDED");
			expect(await app.ledgerViolations()).toEqual([]);
		}, 120_000);

		it("refuses a keep that reuses an Idempotency-Key with a different body", async () => {
			const { payment } = await undeliveredPayment();
			const key = randomUUID();
			expect((await keep(payment.id, key)).status).toBe(200);

			const reused = await app.request<ApiError>(
				"POST",
				`/x402_payments/${payment.id}/keep`,
				{ actor: "ops@example.com", note: "A different note." },
				key,
			);
			expect(reused.status).toBe(422);
			expect(reused.json.error.code).toBe("IDEMPOTENCY_KEY_REUSE");
			expect(await app.ledgerViolations()).toEqual([]);
		}, 120_000);

		it("refuses to keep a delivered payment", async () => {
			const { payment, matchKey } = await x402Payment("DELIVERED");
			await landTransfer(app, matchKey, PRICE_BASE_UNITS);

			const refused = await keep(payment.id, randomUUID());
			expect(refused.status).toBe(409);
			expect(refused.json.error.code).toBe("X402_PAYMENT_NOT_UNDELIVERED");
			expect(await ledgerLegs(app, "x402_payment", payment.id)).toEqual([]);
			expect(await app.ledgerViolations()).toEqual([]);
		}, 120_000);

		it("refuses to keep a payment with a partial refund that succeeded", async () => {
			const { intent, payment } = await undeliveredPayment();
			const { internalAdapter } = app.context;
			const created = await app.database.internalAdapter.createRefund({
				payment_intent_id: intent.id,
				customer_id: customerId,
				amount: 2,
				currency: Currency.USD,
				provider: PROVIDER,
				idempotency_key: randomUUID(),
			});
			await internalAdapter.updateRefundStatusIfCurrent(
				created.id,
				[RefundStatus.PENDING],
				{ status: RefundStatus.PROCESSING },
			);
			const succeeded = await internalAdapter.updateRefundStatusIfCurrent(
				created.id,
				[RefundStatus.PROCESSING],
				{ status: RefundStatus.SUCCEEDED, succeeded_at: new Date() },
			);
			await postSettledRefund(
				app.context.adapter,
				internalAdapter,
				succeeded!,
				0,
			);

			const refused = await keep(payment.id, randomUUID());
			expect(refused.status).toBe(409);
			expect(refused.json.error.code).toBe("X402_PAYMENT_REFUNDED");
			expect(await ledgerLegs(app, "x402_payment", payment.id)).toEqual([]);
			expect(await app.ledgerViolations()).toEqual([]);
		}, 120_000);

		it("does not count a returned settlement excess as a refunded liability", async () => {
			const { intent, payment } = await x402Payment("VERIFIED");
			const { adapter, internalAdapter } = app.context;
			await internalAdapter.moveX402Payment(payment.id, {
				type: "SETTLED_UNDELIVERED",
			});
			await internalAdapter.updatePaymentIntentStatusIfCurrent(
				intent.id,
				[PaymentIntentStatus.PROCESSING],
				{ status: PaymentIntentStatus.SUCCEEDED, completed_at: new Date() },
			);
			await postLedgerGroup(
				adapter,
				paymentCapturedPosting({
					amount: 5,
					currency: Currency.USD,
					network: { provider: PROVIDER, name: "Base Sepolia" },
					settlementExcess: 1,
					sourceId: stripPrefix(intent.id),
					undelivered: true,
				}),
			);
			const created = await app.database.internalAdapter.createRefund({
				payment_intent_id: intent.id,
				customer_id: customerId,
				amount: 5,
				currency: Currency.USD,
				provider: PROVIDER,
				idempotency_key: randomUUID(),
			});
			await internalAdapter.updateRefundStatusIfCurrent(
				created.id,
				[RefundStatus.PENDING],
				{ status: RefundStatus.PROCESSING },
			);
			await internalAdapter.updateRefundStatusIfCurrent(
				created.id,
				[RefundStatus.PROCESSING],
				{ status: RefundStatus.SUCCEEDED, succeeded_at: new Date() },
			);
			await postLedgerGroup(
				adapter,
				refundSettledPosting({
					amount: 5,
					currency: Currency.USD,
					provider: PROVIDER,
					settlementExcess: 1,
					sourceId: created.id,
					heldAsLiability: true,
				}),
			);

			expect(await app.ledgerViolations()).toEqual([]);
		}, 120_000);

		it("moves a delivered payment whose transfer dropped to DELIVERY_LOST with no ledger entry, and holds a re-capture as a liability", async () => {
			const { intent, attempt, payment, matchKey } =
				await x402Payment("DELIVERED");

			const expired = await handleAttemptExpire(
				{ attempt_id: attempt.id, network: NETWORK },
				jobDependencies(
					app,
					lateTransferAdapter({
						transaction: randomHash(),
						amount: PRICE_BASE_UNITS,
						matchKey,
					}),
				),
			);
			expect(expired).toMatchObject({ status: "expired" });
			expect(
				(await app.context.internalAdapter.findPaymentAttempt(attempt.id))
					?.status,
			).toBe("FAILED");
			expect(await statusOf(payment.id)).toBe("DELIVERY_LOST");
			expect(await eventTypes(app, payment.id)).toEqual([
				"x402_payment.delivery_lost",
			]);
			expect(await ledgerLegs(app, "payment_intent", intent.id)).toEqual([]);
			expect(await ledgerLegs(app, "x402_payment", payment.id)).toEqual([]);
			expect(await app.ledgerViolations()).toEqual([]);

			const { result } = await landTransfer(app, matchKey, PRICE_BASE_UNITS);

			expect(result).toMatchObject({ status: "final", matched: true });
			expect(await statusOf(payment.id)).toBe("UNDELIVERED");
			expect(await eventTypes(app, payment.id)).toEqual([
				"x402_payment.delivery_lost",
				"x402_payment.undelivered",
			]);
			expect(await eventPayers(payment.id)).toEqual([
				["x402_payment.delivery_lost", MASKED_PAYER],
				["x402_payment.undelivered", MASKED_PAYER],
			]);
			expect(await ledgerLegs(app, "payment_intent", intent.id)).toEqual([
				["PROVIDER_CLEARING", "DEBIT", 5, "USD"],
				["CREDITS_LIABILITY", "CREDIT", 5, "USD"],
			]);
			expect(await app.ledgerViolations()).toEqual([]);
		}, 120_000);

		type Listed = {
			id: string;
			status: string;
			payer: { type: string; display: string };
			amount: number;
			currency: string;
		};
		type ListPage = { object: "list"; data: Listed[]; has_more: boolean };

		const listAll = async (query: string): Promise<Listed[]> => {
			const rows: Listed[] = [];
			let after: string | undefined;
			for (;;) {
				const page = await app.request<ListPage>(
					"GET",
					`/x402_payments?limit=100&${query}${after === undefined ? "" : `&starting_after=${after}`}`,
					undefined,
					null,
				);
				expect(page.status, JSON.stringify(page.json)).toBe(200);
				rows.push(...page.json.data);
				if (!page.json.has_more) return rows;
				after = page.json.data.at(-1)?.id;
			}
		};

		it("lists exactly the UNDELIVERED payments under status=UNDELIVERED with a masked payer and no secrets", async () => {
			const delivered = await x402Payment("DELIVERED");
			const verified = await x402Payment("VERIFIED");
			const first = await undeliveredPayment();
			const second = await undeliveredPayment();

			const undelivered = await listAll("status=UNDELIVERED");
			const ids = undelivered.map((row) => row.id);
			expect(ids).toContain(first.payment.id);
			expect(ids).toContain(second.payment.id);
			expect(ids).not.toContain(delivered.payment.id);
			expect(ids).not.toContain(verified.payment.id);
			expect(undelivered.every((row) => row.status === "UNDELIVERED")).toBe(
				true,
			);
			const all = await listAll("");
			expect(ids.sort()).toEqual(
				all
					.filter((row) => row.status === "UNDELIVERED")
					.map((row) => row.id)
					.sort(),
			);

			const listed = undelivered.find((row) => row.id === first.payment.id);
			expect(listed).toMatchObject({
				payer: { type: "address", display: "0x2222••••2222" },
				amount: 5,
				currency: "USD",
			});
			const serialized = JSON.stringify(all);
			expect(serialized).not.toContain(PAYER);
			expect(serialized).not.toContain(first.payment.nonce);
			expect(serialized).not.toContain("b".repeat(64));
			expect(serialized).not.toMatch(/"(signature|nonce|request_fingerprint)"/);

			const retrieved = await app.request<Listed>(
				"GET",
				`/x402_payments/${first.payment.id}`,
				undefined,
				null,
			);
			expect(retrieved.status).toBe(200);
			expect(retrieved.json).toMatchObject({
				id: first.payment.id,
				payer: { display: "0x2222••••2222" },
			});
			expect(JSON.stringify(retrieved.json)).not.toContain(PAYER);
		}, 120_000);

		it("pages newest first by keyset cursor without repeating a row", async () => {
			await x402Payment("VERIFIED");
			await x402Payment("VERIFIED");
			const seen: string[] = [];
			let after: string | undefined;
			for (let page = 0; page < 3; page += 1) {
				const result = await app.request<ListPage>(
					"GET",
					`/x402_payments?limit=1${after === undefined ? "" : `&starting_after=${after}`}`,
					undefined,
					null,
				);
				expect(result.status).toBe(200);
				expect(result.json.data).toHaveLength(1);
				after = result.json.data[0]?.id;
				if (after !== undefined) seen.push(after);
			}
			expect(new Set(seen).size).toBe(3);
			expect([...seen].sort().reverse()).toEqual(seen);
		}, 120_000);

		it("hides the x402 payment routes from a caller without the server credential", async () => {
			const { payment } = await x402Payment("VERIFIED");
			for (const path of ["/x402_payments", `/x402_payments/${payment.id}`]) {
				const response = await app.senly.handler(
					new Request(`http://localhost:3000/api/billing${path}`),
				);
				expect(response.status).toBe(404);
				expect(await response.text()).toBe("");
			}
		}, 60_000);
	},
);
