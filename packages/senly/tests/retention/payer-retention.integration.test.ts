import { randomUUID } from "node:crypto";

import { ApiError } from "@senly/errors";
import {
	Currency,
	EventsEnum,
	PaymentIntentStatus,
	PayoutStatus,
	RefundStatus,
	WebHookStatus,
} from "@senly/shared";
import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	setDefaultTimeout,
	test,
} from "vitest";

import { createPaymentContext } from "@/core/context/create-payment-context";
import {
	anonymizeCustomerData,
	exportCustomerData,
} from "@/core/customers/privacy";
import { stripPrefix } from "@/core/db/utils";
import { initSenly } from "@/core/init/base";
import { resolveRetentionOptions, runRetentionPurge } from "@/core/retention";
import { webhookEndpointCreateRequestSchema } from "@/core/schemas";
import { payerHash } from "@/core/security/instance-key";
import type { SenlyOptions } from "@/core/types/init";
import type { Payment } from "@/core/types/payment";
import { DEFAULT_VERSION } from "@/core/utils/version";
import { partialFake } from "@/test-support/partial-fake";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

const skip = integrationUnavailableReason();
const DAY_MS = 24 * 60 * 60 * 1000;
const NOW = new Date("2026-11-27T12:00:00.000Z");
const TEST_SECRET = `whsec_${Buffer.alloc(32, 7).toString("base64")}`;
const WALLET = "0x52908400098527886E0F7030069857D2E4169EE7";
const OTHER_WALLET = "0x1111111111111111111111111111111111112222";
const BASE_URL = "http://localhost:3000";

const fakeRedis = () =>
	partialFake<SenlyOptions["redis"]>({
		get: async () => null,
		set: async () => {},
		del: async () => {},
		getRawClient: () => null,
	});

const auditContext = {
	apiVersion: DEFAULT_VERSION,
	requestId: "req_privacy_test",
	ipAddress: "127.0.0.1",
	userAgent: "senly-test",
};

describe.skipIf(skip !== null)(
	"payer address retention, customer export, and customer anonymize (real PostgreSQL)",
	() => {
		setDefaultTimeout(60_000);
		let database: TestDatabase;
		let senly: Payment<SenlyOptions>;
		const savedWebhookSecret = process.env.SENLY_WEBHOOK_SECRET;

		beforeAll(async () => {
			process.env.SENLY_WEBHOOK_SECRET = TEST_SECRET;
			database = await createTestDatabase();
			senly = initSenly<SenlyOptions>(
				{
					appName: "payer-retention-test",
					baseURL: BASE_URL,
					version: DEFAULT_VERSION,
					database: () => database.adapter,
					redis: fakeRedis(),
				},
				(opts) => createPaymentContext(database.adapter, opts),
			);
			await senly.$context;
		}, 120_000);

		afterAll(async () => {
			await database?.teardown();
			if (savedWebhookSecret === undefined) {
				delete process.env.SENLY_WEBHOOK_SECRET;
			} else {
				process.env.SENLY_WEBHOOK_SECRET = savedWebhookSecret;
			}
		});

		beforeEach(async () => {
			await database.reset();
		});

		const seedCustomerPaymentGraph = async (options?: {
			wallet?: string;
			externalId?: string;
			intentStatus?: PaymentIntentStatus;
			attemptStatus?:
				| "STARTED"
				| "PENDING"
				| "OUTCOME_UNKNOWN"
				| "SUCCEEDED"
				| "FAILED";
			receiptStatus?:
				| "DETECTED"
				| "FINAL"
				| "HELD"
				| "SETTLED"
				| "NEEDS_REVIEW"
				| "UNMATCHED"
				| "IGNORED"
				| "DROPPED";
			refundStatus?: RefundStatus;
			refundSendStatus?:
				| "not_sent"
				| "sent"
				| "outcome_unknown"
				| "answered"
				| "exhausted";
			refundProviderMetadata?: Record<string, string>;
			payoutStatus?: PayoutStatus;
			payoutSendStatus?:
				| "not_sent"
				| "sent"
				| "outcome_unknown"
				| "answered"
				| "exhausted";
			ageDays?: number;
			createViaApi?: boolean;
		}) => {
			const wallet = options?.wallet ?? WALLET;
			const intentStatus = options?.intentStatus ?? PaymentIntentStatus.FAILED;
			const attemptStatus = options?.attemptStatus ?? "SUCCEEDED";
			const receiptStatus = options?.receiptStatus ?? "SETTLED";
			const refundStatus = options?.refundStatus ?? RefundStatus.SUCCEEDED;
			const refundSendStatus = options?.refundSendStatus ?? "answered";
			const ageDays = options?.ageDays ?? 181;
			const finalAt = new Date(NOW.getTime() - ageDays * DAY_MS);

			const customerInput = {
				email: `amina.${randomUUID().slice(0, 8)}@example.co.ke`,
				first_name: "Amina",
				last_name: "Wanjiru",
				phone_number: `+2547${String(Math.floor(Math.random() * 90_000_000 + 10_000_000))}`,
				external_id: options?.externalId ?? `crm_${randomUUID().slice(0, 8)}`,
				metadata: { note: "customer_profile" },
			};
			const customer = options?.createViaApi
				? await senly.customers.create(customerInput)
				: await database.internalAdapter.createCustomer(customerInput);
			const customerId = stripPrefix(customer.id);

			const paymentMethodId = randomUUID();
			await database.pool.query(
				`insert into payment_methods (
					id, customer_id, payment_provider, payer_type, payer_identifier, payer_hash,
					is_default, metadata, deleted, created_at, updated_at
				) values ($1, $2, 'DARAJA', 'address', $3, $4, true, $5::jsonb, false, $6, $6)`,
				[
					paymentMethodId,
					customerId,
					wallet,
					payerHash(TEST_SECRET, { type: "address", value: wallet }),
					JSON.stringify({ source: wallet }),
					finalAt,
				],
			);

			const intentId = randomUUID();
			await database.pool.query(
				`insert into payment_intents (
					id, customer_id, amount, currency, status, description, metadata,
					idempotency_key, completed_at, created_at, updated_at
				) values ($1, $2, 25000, 'USD', $3, $4, $5::jsonb, $6, $7, $8, $8)`,
				[
					intentId,
					customerId,
					intentStatus,
					`intent for ${wallet}`,
					JSON.stringify({ payer_note: wallet, count: 25000, active: true }),
					`pi_idem_${intentId}`,
					intentStatus === PaymentIntentStatus.SUCCEEDED ? finalAt : null,
					finalAt,
				],
			);

			const txId = randomUUID();
			const providerTxId = `0xtx_${randomUUID().replaceAll("-", "")}`;
			await database.pool.query(
				`insert into transactions (
					id, payment_intent_id, customer_id, provider, provider_reference,
					type, status, amount, currency, provider_metadata, description, metadata,
					created_at, updated_at
				) values ($1, $2, $3, 'DARAJA', $4, 'PAYMENT', 'COMPLETED', 25000, 'USD', $5::jsonb, $6, $7::jsonb, $8, $8)`,
				[
					txId,
					intentId,
					customerId,
					providerTxId,
					JSON.stringify({ from: wallet }),
					`tx from ${wallet}`,
					JSON.stringify({ sender: wallet }),
					finalAt,
				],
			);

			const receiptId = randomUUID();
			const hash = payerHash(TEST_SECRET, { type: "address", value: wallet });
			await database.pool.query(
				`insert into payment_receipts (
					id, provider, provider_transaction_id, payment_reference, amount, currency,
					provider_transaction_time, provider_recorded_at, receiver_account_id,
					payer_phone_number, payer_is_masked, matched_invoice_id, payment_intent_id,
					transaction_record_id, raw_payload, simulated, status, status_changes,
					network, asset_id, asset_amount, payer_type, payer_identifier, payer_hash,
					account, occurred_at, settled_at, raw, created_at, updated_at
				) values (
					$1, 'DARAJA', $2, $3, 25000, 'USD',
					'20260530120000', $4, '0xmerchant',
					'', false, null, $5,
					$6, $7::jsonb, false, $8, $9::jsonb,
					'base', 'usdc', '250000000', 'address', $10, $11,
					'0xmerchant', $4, $12, $13::jsonb, $4, $4
				)`,
				[
					receiptId,
					providerTxId,
					`ref_${receiptId.slice(0, 8)}`,
					finalAt,
					intentId,
					txId,
					JSON.stringify({ from: wallet, txHash: providerTxId }),
					receiptStatus,
					JSON.stringify([{ status: receiptStatus, note: wallet }]),
					wallet,
					hash,
					receiptStatus === "SETTLED" ? finalAt : null,
					JSON.stringify({ sender: wallet.toLowerCase(), amount: 25000 }),
				],
			);

			const attemptId = randomUUID();
			await database.pool.query(
				`insert into payment_attempts (
					id, payment_intent_id, provider, network, account, flow, status,
					reference, provider_reference, payer_type, payer_identifier, payer_hash,
					amount, currency, asset_id, asset_symbol, asset_decimals, asset_unit,
					asset_amount, next_action, last_error, raw, receipt_id, created_at, updated_at
				) values (
					$1, $2, 'DARAJA', 'base', '0xmerchant', 'PAYER_TRANSFER', $3,
					$4, $5, 'address', $6, $7,
					25000, 'USD', 'usdc', 'USDC', 6, 'USD',
					'250000000', $8::jsonb, $9::jsonb, $10::jsonb, $11, $12, $12
				)`,
				[
					attemptId,
					intentId,
					attemptStatus,
					`ref_${attemptId.slice(0, 8)}`,
					`prov_${attemptId.slice(0, 8)}`,
					wallet,
					hash,
					JSON.stringify({ type: "transfer", from: wallet }),
					JSON.stringify({ message: `retry for ${wallet}` }),
					JSON.stringify({ payer_address: wallet, receipt: providerTxId }),
					receiptId,
					finalAt,
				],
			);

			const refundId = randomUUID();
			await database.pool.query(
				`insert into refunds (
					id, payment_intent_id, transaction_id, customer_id, provider,
					amount, currency, status, send_status, reason, idempotency_key,
					provider_metadata, metadata, description, last_error,
					succeeded_at, failed_at, created_at, updated_at
				) values (
					$1, $2, $3, $4, 'DARAJA',
					5000, 'USD', $5, $6, 'REQUESTED_BY_CUSTOMER', $7,
					$8::jsonb, $9::jsonb, $10, $11::jsonb,
					$12, $13, $14, $14
				)`,
				[
					refundId,
					intentId,
					txId,
					customerId,
					refundStatus,
					refundSendStatus,
					`ref_idem_${refundId}`,
					JSON.stringify(
						options?.refundProviderMetadata ?? { destination: wallet },
					),
					JSON.stringify({ wallet_ref: wallet }),
					`refund for ${wallet}`,
					JSON.stringify({ detail: wallet }),
					refundStatus === RefundStatus.SUCCEEDED ? finalAt : null,
					refundStatus === RefundStatus.FAILED ? finalAt : null,
					finalAt,
				],
			);

			const refundParty = await database.internalAdapter.createRefundParty({
				refund_id: refundId,
				role: "destination",
				payer_type: "address",
				payer_identifier: wallet,
				payer_hash: hash,
			});
			await database.pool.query(
				"update refund_parties set created_at = $2 where id = $1",
				[stripPrefix(refundParty.id), finalAt],
			);

			let payoutId: string | null = null;
			if (options?.payoutStatus) {
				payoutId = randomUUID();
				await database.pool.query(
					`insert into payouts (
						id, customer_id, provider, amount, currency, status, send_status,
						recipient_identifier, receiver_party_public_name, provider_metadata,
						metadata, description, last_error, originator_conversation_id,
						idempotency_key, succeeded_at, failed_at, created_at, updated_at
					) values (
						$1, $2, 'DARAJA', 5000, 'USD', $3, $4,
						$5, $6, $7::jsonb,
						$8::jsonb, $9, $10::jsonb, $11,
						$12, $13, $14, $15, $15
					)`,
					[
						payoutId,
						customerId,
						options.payoutStatus,
						options.payoutSendStatus ?? "answered",
						"+254712345678",
						"Amina Wanjiru",
						JSON.stringify({ wallet }),
						JSON.stringify({ source: wallet }),
						`payout for ${wallet}`,
						JSON.stringify({ error: wallet }),
						`orig_${payoutId}`,
						`po_idem_${payoutId}`,
						options.payoutStatus === PayoutStatus.SUCCEEDED ? finalAt : null,
						options.payoutStatus === PayoutStatus.FAILED ? finalAt : null,
						finalAt,
					],
				);
			}

			const endpoint = await database.internalAdapter.createWebhookEndpoint(
				webhookEndpointCreateRequestSchema.parse({
					url: `https://hooks.example.com/${randomUUID()}`,
					enabled_events: [EventsEnum.PAYMENT_RECEIPT_SETTLED],
					api_version: DEFAULT_VERSION,
				}),
			);
			const eventId = randomUUID();
			await database.pool.query(
				`insert into events (
					id, type, data, object_type, object_id, api_version, idempotency_key, created_at
				) values ($1, $2, $3::jsonb, 'payment_receipt', $4, $5, $6, $7)`,
				[
					eventId,
					EventsEnum.PAYMENT_RECEIPT_SETTLED,
					JSON.stringify({
						receipt_id: `rcpt_${receiptId}`,
						payer_identifier: wallet,
						note: `settled from ${wallet.toLowerCase()}`,
					}),
					`rcpt_${receiptId}`,
					DEFAULT_VERSION,
					`evt_idem_${eventId}`,
					finalAt,
				],
			);
			const delivery = await database.internalAdapter.createWebhookDelivery({
				endpoint_id: stripPrefix(endpoint.id),
				event_id: eventId,
				url: endpoint.url,
				payload: {
					id: `evt_${eventId}`,
					object: "event",
					type: EventsEnum.PAYMENT_RECEIPT_SETTLED,
					object_type: "payment_receipt",
					object_id: `rcpt_${receiptId}`,
					api_version: DEFAULT_VERSION,
					data: { payer_address: wallet },
				},
			});
			await database.pool.query(
				"update webhook_deliveries set status = $2, response_body = $3, error = $4 where id = $1",
				[
					stripPrefix(delivery.id),
					WebHookStatus.SUCCEEDED,
					`received for ${wallet}`,
					`transient error for ${wallet}`,
				],
			);

			const eventRecordId = randomUUID();
			await database.pool.query(
				`insert into provider_event_records (
					id, provider, provider_account_id, event_id, event_type, raw_payload,
					payload_hash, status, payment_intent_id, created_at, updated_at
				) values ($1, 'DARAJA', '0xmerchant', $2, 'transfer.settled', $3, $4, 'processed', $5, $6, $6)`,
				[
					eventRecordId,
					`pe_${eventRecordId}`,
					JSON.stringify({ sender: wallet }),
					"b".repeat(64),
					intentId,
					finalAt,
				],
			);

			const callbackId = randomUUID();
			await database.pool.query(
				`insert into provider_callbacks (
					id, provider, route, kind, headers, token_present, body, body_bytes,
					body_truncated, response_body, outcome, currency, payment_intent_id,
					payment_receipt_id, provider_event_record_id, created_at, updated_at
				) values ($1, 'DARAJA', '/callback', 'transfer', '{}'::jsonb, true, $2::jsonb, 64, false, $3::jsonb, 'processed', 'USD', $4, $5, $6, $7, $7)`,
				[
					callbackId,
					JSON.stringify({ from: wallet }),
					JSON.stringify({ ack: wallet }),
					intentId,
					receiptId,
					eventRecordId,
					finalAt,
				],
			);

			return {
				customer,
				customerId,
				paymentMethodId,
				intentId,
				txId,
				providerTxId,
				receiptId,
				attemptId,
				refundId,
				refundPartyId: stripPrefix(refundParty.id),
				payoutId,
				eventId,
				deliveryId: stripPrefix(delivery.id),
				callbackId,
				eventRecordId,
			};
		};

		test("AC1: an address payer on a SETTLED receipt is removed on the first retention run after 180 days while amounts, transaction ids, phone payers, and open rows stay unchanged", async () => {
			const expired = await seedCustomerPaymentGraph({
				wallet: WALLET,
				ageDays: 181,
			});
			const recent = await seedCustomerPaymentGraph({
				wallet: OTHER_WALLET,
				ageDays: 179,
			});
			const oldOpen = await seedCustomerPaymentGraph({
				wallet: "0x2222222222222222222222222222222222223333",
				attemptStatus: "PENDING",
				receiptStatus: "HELD",
				refundStatus: RefundStatus.PENDING,
				ageDays: 220,
			});

			const phoneReceiptId = randomUUID();
			const oldDate = new Date(NOW.getTime() - 200 * DAY_MS);
			await database.pool.query(
				`insert into payment_receipts (
					id, provider, provider_transaction_id, payment_reference, amount, currency,
					provider_transaction_time, provider_recorded_at, receiver_account_id,
					payer_phone_number, normalized_payer_phone_number, payer_is_masked,
					raw_payload, simulated, status, status_changes,
					network, asset_id, asset_amount, payer_type, payer_identifier, payer_hash,
					account, occurred_at, settled_at, created_at, updated_at
				) values (
					$1, 'DARAJA', 'MP_OLD_PHONE', 'REF_PHONE', 10000, 'KES',
					'20260501120000', $2, '174379',
					'+254712345678', '254712345678', false,
					'{}'::jsonb, false, 'SETTLED', '[]'::jsonb,
					'mpesa', 'KES', '10000', 'phone', '254712345678', $3,
					'174379', $2, $2, $2, $2
				)`,
				[
					phoneReceiptId,
					oldDate,
					payerHash(TEST_SECRET, { type: "phone", value: "254712345678" }),
				],
			);

			const retention = resolveRetentionOptions(undefined);
			const firstRun = await runRetentionPurge(
				{ internalAdapter: database.internalAdapter },
				{ now: NOW, retention, batchSize: 100, maxBatches: 5 },
			);

			expect(firstRun.payer_addresses).toBe(3);

			const expiredReceipt = (
				await database.pool.query(
					`select payer_type, payer_identifier, payer_hash, payer_removed_at,
					        amount, currency, provider_transaction_id, transaction_record_id,
					        payment_intent_id, raw_payload, raw, status_changes
					 from payment_receipts where id = $1`,
					[expired.receiptId],
				)
			).rows[0]!;
			expect(expiredReceipt.payer_type).toBe("address");
			expect(expiredReceipt.payer_identifier).toBeNull();
			expect(expiredReceipt.payer_hash).toBeNull();
			expect(expiredReceipt.payer_removed_at).not.toBeNull();
			expect(Number(expiredReceipt.amount)).toBe(25_000);
			expect(expiredReceipt.currency).toBe("USD");
			expect(expiredReceipt.provider_transaction_id).toBe(expired.providerTxId);
			expect(expiredReceipt.transaction_record_id).toBe(expired.txId);
			expect(expiredReceipt.payment_intent_id).toBe(expired.intentId);
			expect(
				JSON.stringify(expiredReceipt.raw_payload).toLowerCase(),
			).not.toContain(WALLET.toLowerCase());
			expect(JSON.stringify(expiredReceipt.raw).toLowerCase()).not.toContain(
				WALLET.toLowerCase(),
			);
			expect(
				JSON.stringify(expiredReceipt.status_changes).toLowerCase(),
			).not.toContain(WALLET.toLowerCase());

			const expiredAttempt = (
				await database.pool.query(
					`select payer_identifier, payer_hash, payer_removed_at, amount, currency, raw, next_action, last_error
					 from payment_attempts where id = $1`,
					[expired.attemptId],
				)
			).rows[0]!;
			expect(expiredAttempt.payer_identifier).toBeNull();
			expect(expiredAttempt.payer_hash).toBeNull();
			expect(expiredAttempt.payer_removed_at).not.toBeNull();
			expect(Number(expiredAttempt.amount)).toBe(25_000);
			expect(expiredAttempt.currency).toBe("USD");
			expect(JSON.stringify(expiredAttempt.raw).toLowerCase()).not.toContain(
				WALLET.toLowerCase(),
			);
			expect(
				JSON.stringify(expiredAttempt.next_action).toLowerCase(),
			).not.toContain(WALLET.toLowerCase());
			expect(
				JSON.stringify(expiredAttempt.last_error).toLowerCase(),
			).not.toContain(WALLET.toLowerCase());

			const expiredPartyCount = (
				await database.pool.query(
					"select count(*)::int as count from refund_parties where id = $1",
					[expired.refundPartyId],
				)
			).rows[0]!.count;
			expect(expiredPartyCount).toBe(0);

			const openReceiptRow = (
				await database.pool.query(
					"select payer_identifier, payer_removed_at from payment_receipts where id = $1",
					[oldOpen.receiptId],
				)
			).rows[0]!;
			expect(openReceiptRow.payer_identifier).toBe(
				"0x2222222222222222222222222222222222223333",
			);
			expect(openReceiptRow.payer_removed_at).toBeNull();

			const openAttemptRow = (
				await database.pool.query(
					"select payer_identifier, payer_removed_at from payment_attempts where id = $1",
					[oldOpen.attemptId],
				)
			).rows[0]!;
			expect(openAttemptRow.payer_identifier).toBe(
				"0x2222222222222222222222222222222222223333",
			);
			expect(openAttemptRow.payer_removed_at).toBeNull();

			const recentReceipt = (
				await database.pool.query(
					"select payer_identifier, payer_removed_at from payment_receipts where id = $1",
					[recent.receiptId],
				)
			).rows[0]!;
			expect(recentReceipt.payer_identifier).toBe(OTHER_WALLET);
			expect(recentReceipt.payer_removed_at).toBeNull();

			const phoneReceipt = (
				await database.pool.query(
					"select payer_identifier, payer_removed_at from payment_receipts where id = $1",
					[phoneReceiptId],
				)
			).rows[0]!;
			expect(phoneReceipt.payer_identifier).toBe("254712345678");
			expect(phoneReceipt.payer_removed_at).toBeNull();

			const secondRun = await runRetentionPurge(
				{ internalAdapter: database.internalAdapter },
				{ now: NOW, retention, batchSize: 100, maxBatches: 5 },
			);
			expect(secondRun.payer_addresses).toBe(0);
		});

		test("AC2: with retention.payerAddressDays: false, nothing is removed", async () => {
			const seeded = await seedCustomerPaymentGraph({
				wallet: WALLET,
				ageDays: 400,
			});

			const counts = await runRetentionPurge(
				{ internalAdapter: database.internalAdapter },
				{
					now: NOW,
					retention: resolveRetentionOptions({ payerAddressDays: false }),
					batchSize: 100,
					maxBatches: 5,
				},
			);

			expect(counts.payer_addresses).toBe(0);
			const receipt = (
				await database.pool.query(
					"select payer_identifier, payer_hash, payer_removed_at from payment_receipts where id = $1",
					[seeded.receiptId],
				)
			).rows[0]!;
			expect(receipt.payer_identifier).toBe(WALLET);
			expect(receipt.payer_hash).not.toBeNull();
			expect(receipt.payer_removed_at).toBeNull();

			const attempt = (
				await database.pool.query(
					"select payer_identifier, payer_removed_at from payment_attempts where id = $1",
					[seeded.attemptId],
				)
			).rows[0]!;
			expect(attempt.payer_identifier).toBe(WALLET);
			expect(attempt.payer_removed_at).toBeNull();

			const partyCount = (
				await database.pool.query(
					"select count(*)::int as count from refund_parties where id = $1",
					[seeded.refundPartyId],
				)
			).rows[0]!.count;
			expect(partyCount).toBe(1);
		});

		test("AC3 & AC4: export holds the full address before anonymisation, works after anonymisation with zero raw address, and anonymisation scrubs all customer-linked tables, events, and webhook deliveries", async () => {
			const seeded = await seedCustomerPaymentGraph({
				wallet: WALLET,
				ageDays: 10,
				refundStatus: RefundStatus.FAILED,
				refundProviderMetadata: {
					reversal_failure_confirmed_at: NOW.toISOString(),
					destination: WALLET,
				},
				payoutStatus: PayoutStatus.FAILED,
				createViaApi: true,
			});

			const allocatedReceiptId = randomUUID();
			const priorRemovedAt = new Date("2026-10-01T00:00:00.000Z");
			await database.pool.query(
				`insert into payment_receipts (
					id, provider, provider_transaction_id, payment_reference, amount, currency,
					provider_transaction_time, provider_recorded_at, receiver_account_id,
					payer_phone_number, payer_is_masked, payment_intent_id,
					raw_payload, simulated, status, status_changes,
					network, asset_id, asset_amount, payer_type, payer_identifier, payer_hash,
					payer_removed_at, account, occurred_at, settled_at, raw, created_at, updated_at
				) values (
					$1, 'DARAJA', $2, 'ALLOC_REF', 5000, 'USD',
					'20261001000000', $3, '0xmerchant',
					'', false, null,
					$4::jsonb, false, 'SETTLED', '[]'::jsonb,
					'base', 'usdc', '50000000', 'address', null, null,
					$3, '0xmerchant', $3, $3, $5::jsonb, $3, $3
				)`,
				[
					allocatedReceiptId,
					`0xalloc_${allocatedReceiptId.slice(0, 8)}`,
					priorRemovedAt,
					JSON.stringify({ extra: WALLET }),
					JSON.stringify({ leaked: WALLET }),
				],
			);
			await database.pool.query(
				`insert into payment_receipt_allocations (
					id, receipt_id, payment_intent_id, attempt_id, amount, currency, created_at
				) values ($1, $2, $3, $4, 5000, 'USD', $5)`,
				[
					randomUUID(),
					allocatedReceiptId,
					seeded.intentId,
					seeded.attemptId,
					priorRemovedAt,
				],
			);
			const x402PaymentId = randomUUID();
			await database.pool.query(
				`insert into x402_payments (
					id, payment_intent_id, attempt_id, network, asset_id, payer, nonce,
					resource_url, resource_url_hash, method, request_fingerprint,
					status, send_status, created_at, updated_at
				) values (
					$1, $2, $3, 'base', 'usdc', $4, $5,
					'https://api.example.com/quote', $6, 'GET', $6,
					'UNDELIVERED', 'answered', $7, $7
				)`,
				[
					x402PaymentId,
					seeded.intentId,
					seeded.attemptId,
					WALLET.toLowerCase(),
					`0x${"ab".repeat(32)}`,
					"c".repeat(64),
					priorRemovedAt,
				],
			);
			const x402EventId = randomUUID();
			await database.pool.query(
				`insert into events (
					id, type, data, object_type, object_id, api_version, idempotency_key, created_at
				) values ($1, $2, $3::jsonb, 'x402_payment', $4, $5, $6, $7)`,
				[
					x402EventId,
					EventsEnum.X402_PAYMENT_UNDELIVERED,
					JSON.stringify({
						x402_payment: {
							id: `x402_${x402PaymentId}`,
							payer: { type: "address", display: WALLET.toLowerCase() },
						},
					}),
					`x402_${x402PaymentId}`,
					DEFAULT_VERSION,
					`evt_idem_${x402EventId}`,
					priorRemovedAt,
				],
			);

			const exportedBefore = await senly.customers.export({
				id: seeded.customer.id,
			});
			expect(exportedBefore.object).toBe("customer_export");
			expect(exportedBefore.customer.id).toBe(seeded.customer.id);
			expect(exportedBefore.payment_methods[0]?.payer_identifier).toBe(WALLET);
			expect(exportedBefore.payment_attempts[0]?.payer_identifier).toBe(WALLET);
			expect(
				exportedBefore.payment_receipts.some(
					(r) => r.payer_identifier === WALLET,
				),
			).toBe(true);
			expect(exportedBefore.transactions[0]?.id).toBe(`txn_${seeded.txId}`);
			expect(exportedBefore.refund_parties[0]?.payer_identifier).toBe(WALLET);

			const anonymized = await senly.customers.anonymize({
				id: seeded.customer.id,
			});
			expect(anonymized).toMatchObject({
				id: seeded.customer.id,
				object: "customer",
				anonymized: true,
				removed: {
					payment_attempts: 1,
					payment_receipts: 2,
					refund_parties: 1,
					payment_methods: 1,
				},
			});
			expect(anonymized.removed.events).toBeGreaterThanOrEqual(2);
			expect(anonymized.removed.webhook_deliveries).toBeGreaterThanOrEqual(1);

			const allocatedReceiptAfter = (
				await database.pool.query(
					"select payer_removed_at from payment_receipts where id = $1",
					[allocatedReceiptId],
				)
			).rows[0]!;
			expect(new Date(allocatedReceiptAfter.payer_removed_at).getTime()).toBe(
				priorRemovedAt.getTime(),
			);

			const tablesToScan = [
				"customers",
				"payment_methods",
				"payment_intents",
				"payment_attempts",
				"payment_receipts",
				"refund_parties",
				"transactions",
				"refunds",
				"payouts",
				"subscriptions",
				"credit_notes",
				"invoices",
				"checkout_sessions",
				"email_deliveries",
				"provider_callbacks",
				"provider_event_records",
				"events",
				"webhook_deliveries",
				"audit_logs",
			] as const;

			const needle = WALLET.toLowerCase();
			for (const table of tablesToScan) {
				const rows = (await database.pool.query(`select * from "${table}"`))
					.rows;
				const serialized = JSON.stringify(rows).toLowerCase();
				expect(serialized, `raw wallet leaked in ${table}`).not.toContain(
					needle,
				);
			}

			const receiptEventRow = (
				await database.pool.query(
					"select data_redacted_at from events where id = $1",
					[seeded.eventId],
				)
			).rows[0]!;
			expect(receiptEventRow.data_redacted_at).toBeNull();
			const deliveryRow = (
				await database.pool.query(
					"select payload_redacted_at, error from webhook_deliveries where id = $1",
					[seeded.deliveryId],
				)
			).rows[0]!;
			expect(deliveryRow.payload_redacted_at).toBeNull();
			expect(String(deliveryRow.error).toLowerCase()).not.toContain(needle);

			const customerEvents = (
				await database.pool.query(
					"select data, data_redacted_at from events where object_type = 'customer' and object_id = $1",
					[seeded.customerId],
				)
			).rows;
			expect(customerEvents.length).toBeGreaterThanOrEqual(1);
			for (const row of customerEvents) {
				expect(row.data).toEqual({});
				expect(row.data_redacted_at).not.toBeNull();
			}
			const x402Event = (
				await database.pool.query("select data from events where id = $1", [
					x402EventId,
				])
			).rows[0]!;
			expect(x402Event.data).toEqual({
				x402_payment: {
					id: `x402_${x402PaymentId}`,
					payer: { type: "address", display: "••••" },
				},
			});

			const exportedAfter = await senly.customers.export({
				id: seeded.customer.id,
			});
			expect(exportedAfter.customer.deleted).toBe(true);
			expect(exportedAfter.customer.deleted_at).not.toBeNull();
			expect(JSON.stringify(exportedAfter).toLowerCase()).not.toContain(needle);

			const auditActions = (
				await database.pool.query<{ action: string }>(
					"select metadata->>'action' as action from audit_logs where object_id = $1 order by created_at asc",
					[seeded.customerId],
				)
			).rows.map((row) => row.action);
			expect(auditActions).toContain("customer.export");
			expect(auditActions).toContain("customer.anonymize");
		});

		test.each(["25000", "true"])(
			"anonymize succeeds when customer.external_id is %s without corrupting JSON numbers, booleans, or keys",
			async (externalId) => {
				const seeded = await seedCustomerPaymentGraph({
					wallet: WALLET,
					externalId,
					ageDays: 5,
				});

				const result = await anonymizeCustomerData(
					database.adapter,
					database.internalAdapter,
					seeded.customer.id,
					auditContext,
					NOW,
				);
				expect(result.anonymized).toBe(true);

				const intent = (
					await database.pool.query(
						"select metadata from payment_intents where id = $1",
						[seeded.intentId],
					)
				).rows[0]!;
				expect(intent.metadata).toEqual({
					payer_note: "••••",
					count: 25000,
					active: true,
				});
			},
		);

		test.each([
			{
				label: "PROCESSING payment intent",
				options: { intentStatus: PaymentIntentStatus.PROCESSING },
			},
			{
				label: "REQUIRES_ACTION payment intent",
				options: { intentStatus: PaymentIntentStatus.REQUIRES_ACTION },
			},
			{
				label: "live STARTED payment attempt",
				options: { attemptStatus: "STARTED" as const },
			},
			{
				label: "live PENDING payment attempt",
				options: { attemptStatus: "PENDING" as const },
			},
			{
				label: "live OUTCOME_UNKNOWN payment attempt",
				options: { attemptStatus: "OUTCOME_UNKNOWN" as const },
			},
			{
				label: "open DETECTED payment receipt",
				options: { receiptStatus: "DETECTED" as const },
			},
			{
				label: "open HELD payment receipt",
				options: { receiptStatus: "HELD" as const },
			},
			{
				label: "open NEEDS_REVIEW payment receipt",
				options: { receiptStatus: "NEEDS_REVIEW" as const },
			},
			{
				label: "open UNMATCHED payment receipt",
				options: { receiptStatus: "UNMATCHED" as const },
			},
			{
				label: "open PENDING refund",
				options: { refundStatus: RefundStatus.PENDING },
			},
			{
				label: "FAILED refund with unconfirmed reversal failure",
				options: {
					refundStatus: RefundStatus.FAILED,
					refundProviderMetadata: {
						originator_conversation_id: "oc_unconfirmed_1",
					},
				},
			},
			{
				label: "FAILED refund with outcome_unknown send_status",
				options: {
					refundStatus: RefundStatus.FAILED,
					refundSendStatus: "outcome_unknown" as const,
				},
			},
			{
				label: "open PENDING payout",
				options: { payoutStatus: PayoutStatus.PENDING },
			},
			{
				label: "FAILED payout with outcome_unknown send_status",
				options: {
					payoutStatus: PayoutStatus.FAILED,
					payoutSendStatus: "outcome_unknown" as const,
				},
			},
		])(
			"AC5: anonymise during a $label returns 409 CUSTOMER_HAS_OPEN_PAYMENTS and leaves data intact",
			async ({ options }) => {
				const seeded = await seedCustomerPaymentGraph({
					wallet: WALLET,
					ageDays: 1,
					...options,
				});

				let caught: unknown;
				try {
					await anonymizeCustomerData(
						database.adapter,
						database.internalAdapter,
						seeded.customer.id,
						auditContext,
						NOW,
					);
				} catch (error) {
					caught = error;
				}

				expect(caught).toBeInstanceOf(ApiError);
				if (!(caught instanceof ApiError)) {
					throw new Error("Expected ApiError");
				}
				expect(caught.statusCode).toBe(409);
				expect(caught.errorCode).toBe("CUSTOMER_HAS_OPEN_PAYMENTS");

				const exported = await exportCustomerData(
					database.adapter,
					database.internalAdapter,
					seeded.customer.id,
					auditContext,
					NOW,
				);
				expect(exported.payment_attempts[0]?.payer_identifier).toBe(WALLET);
				expect(exported.payment_receipts[0]?.payer_identifier).toBe(WALLET);
			},
		);

		test("anonymize and export routes are server-only over HTTP", async () => {
			const seeded = await seedCustomerPaymentGraph({
				wallet: WALLET,
				ageDays: 5,
			});

			const exportRes = await senly.handler(
				new Request(
					`${BASE_URL}/api/billing/customers/${seeded.customer.id}/export`,
					{ method: "GET" },
				),
			);
			expect(exportRes.status).toBe(404);
			expect(await exportRes.text()).toBe("");

			const anonymizeRes = await senly.handler(
				new Request(
					`${BASE_URL}/api/billing/customers/${seeded.customer.id}/anonymize`,
					{ method: "POST", body: "{}" },
				),
			);
			expect(anonymizeRes.status).toBe(404);
			expect(await anonymizeRes.text()).toBe("");
		});
	},
);
