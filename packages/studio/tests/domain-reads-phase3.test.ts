import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

import type { DomainContext } from "../src/lanes/domain";
import {
	DETAIL_RELATED_LIMIT,
	deliveryListQuerySchema,
	eventListQuerySchema,
	paymentIntentListQuerySchema,
	transactionListQuerySchema,
	webhookEndpointListQuerySchema,
} from "../src/lanes/domain/contract";
import {
	readCustomerDetail,
	readEventDetail,
	readEvents,
	readRefundTarget,
	readPaymentIntentDetail,
	readPaymentIntents,
	readTransactionDetail,
	readTransactions,
	readWebhookDeliveries,
	readWebhookDeliveryDetail,
	readWebhookEndpointDetail,
	readWebhookEndpoints,
} from "../src/lanes/domain/read";
import { MPESA_REGISTRY } from "./support/payment-registry";
import { rejection } from "./support/rejection";

const skip = integrationUnavailableReason();

const uuid = (tail: string): string =>
	`00000000-0000-4000-8000-${tail.padStart(12, "0")}`;

const BASE = Date.parse("2026-09-14T12:00:00Z");
const HOUR = 3_600_000;
const MINUTE = 60_000;
const SECOND = 1_000;
const at = (offsetMs: number): Date => new Date(BASE + offsetMs);

const INTENT = [uuid("1000"), uuid("1001"), uuid("1002"), uuid("1003")];
const INTENT_STATUS = [
	"SUCCEEDED",
	"FAILED",
	"PROCESSING",
	"REQUIRES_CONFIRMATION",
] as const;
const INTENT_AMOUNT = [2500, 1800, 3200, 900];

const TXN = [uuid("2000"), uuid("2001"), uuid("2002"), uuid("2003")];
const TXN_STATUS = ["COMPLETED", "FAILED", "PENDING", "COMPLETED"] as const;
const TXN_AMOUNT = [2500, 1800, 3200, 1250];

const GROUP = [uuid("3000"), uuid("3001")];
const REFUND_SOURCE = uuid("3fff");

const EVT = uuid("4000");
const EVT_FAILED = uuid("4001");
const EVT_NO_OBJECT = uuid("4002");
const EVT_CUSTOMER = uuid("4003");

const WE_ACTIVE = uuid("5000");
const WE_INACTIVE = uuid("5001");
const WE_DELETED = uuid("5002");

const WHD = [uuid("6000"), uuid("6001"), uuid("6002")];

describe.skipIf(skip !== null)(
	"studio domain reads phase 3 (real PostgreSQL)",
	() => {
		let kit: TestDatabase;
		let ctx: DomainContext;
		let ownerId: string;
		let ownerUuid: string;

		beforeAll(async () => {
			kit = await createTestDatabase();

			const created: string[] = [];
			for (const customer of [
				{
					email: "ada@example.com",
					first_name: "Ada",
					last_name: "Lovelace",
					phone_number: "+254700000001",
				},
				{
					email: "brian@example.com",
					first_name: "Brian",
					last_name: "Kernighan",
					phone_number: "+254700000002",
				},
				{
					email: "carol@example.com",
					first_name: "Carol",
					last_name: "Shaw",
					phone_number: "+254700000003",
				},
			]) {
				const response = await kit.internalAdapter.createCustomer(customer);
				created.push(response.id);
			}
			ownerId = created[0] ?? "";
			ownerUuid = ownerId.slice("cus_".length);

			for (const [index, id] of INTENT.entries()) {
				const createdAt = at(index * HOUR);
				await kit.pool.query(
					`insert into payment_intents
					 (id, customer_id, amount, currency,
					  status, description, completed_at, created_at, updated_at)
					 values ($1, $2, $3, 'KES', $4, $5, $6, $7, $7)`,
					[
						id,
						ownerUuid,
						INTENT_AMOUNT[index],
						INTENT_STATUS[index],
						`seed intent ${index}`,
						INTENT_STATUS[index] === "SUCCEEDED" ? createdAt : null,
						createdAt,
					],
				);
				await kit.pool.query(
					`insert into payment_attempts
					 (id, payment_intent_id, provider, network, account, flow, status,
					  payer_type, payer_identifier, amount, currency,
					  asset_id, asset_symbol, asset_decimals, asset_unit, asset_amount,
					  created_at, updated_at)
					 values ($1, $1, 'DARAJA', 'mpesa', '174379', 'PUSH_PROMPT',
					  case when $2 = 'SUCCEEDED' then 'SUCCEEDED'::payment_attempt_status
					       when $2 = 'PROCESSING' then 'PENDING'::payment_attempt_status
					       else 'FAILED'::payment_attempt_status end,
					  'phone', '+254700000001', $3::bigint, 'KES',
					  'KES', 'KES', 2, 'KES', $3::bigint::numeric, $4, $4)`,
					[id, INTENT_STATUS[index], INTENT_AMOUNT[index], createdAt],
				);
				await kit.pool.query(
					`update payment_intents set latest_attempt_id = $1 where id = $1`,
					[id],
				);
			}

			for (const [index, id] of TXN.entries()) {
				const createdAt = at(index * HOUR + 30 * MINUTE);
				await kit.pool.query(
					`insert into transactions
					 (id, customer_id, payment_intent_id, amount, currency, type, status,
					  provider, provider_reference, description, created_at, updated_at)
					 values ($1, $2, $3, $4, 'KES', 'PAYMENT', $5, 'DARAJA', $6, $7, $8, $8)`,
					[
						id,
						ownerUuid,
						index === 3 ? INTENT[0] : INTENT[index],
						TXN_AMOUNT[index],
						TXN_STATUS[index],
						`DAR-REF-000${index}`,
						`seed transaction ${index}`,
						createdAt,
					],
				);
			}

			const ledger = [
				{
					id: uuid("3100"),
					group: GROUP[0],
					account: "PROVIDER_CLEARING",
					direction: "DEBIT",
					amount: TXN_AMOUNT[0],
					sourceType: "payment_intent",
					sourceId: INTENT[0],
					txn: TXN[0],
					at: at(31 * MINUTE),
				},
				{
					id: uuid("3101"),
					group: GROUP[0],
					account: "REVENUE",
					direction: "CREDIT",
					amount: TXN_AMOUNT[0],
					sourceType: "payment_intent",
					sourceId: INTENT[0],
					txn: TXN[0],
					at: at(31 * MINUTE),
				},
				{
					id: uuid("3110"),
					group: GROUP[1],
					account: "REFUNDS_PAYABLE",
					direction: "DEBIT",
					amount: TXN_AMOUNT[3],
					sourceType: "refund",
					sourceId: REFUND_SOURCE,
					txn: TXN[3],
					at: at(3 * HOUR + 31 * MINUTE),
				},
				{
					id: uuid("3111"),
					group: GROUP[1],
					account: "PROVIDER_CLEARING",
					direction: "CREDIT",
					amount: TXN_AMOUNT[3],
					sourceType: "refund",
					sourceId: REFUND_SOURCE,
					txn: TXN[3],
					at: at(3 * HOUR + 31 * MINUTE),
				},
			];
			for (const leg of ledger) {
				await kit.pool.query(
					`insert into ledger_entries
					 (id, entry_group_id, account, direction, amount, currency,
					  source_type, source_id, transaction_id, created_at, provider)
					 values ($1, $2, $3::ledger_account, $4::ledger_direction, $5, 'KES',
					         $6, $7, $8, $9, $10)`,
					[
						leg.id,
						leg.group,
						leg.account,
						leg.direction,
						leg.amount,
						leg.sourceType,
						leg.sourceId,
						leg.txn,
						leg.at,
						leg.account === "PROVIDER_CLEARING" ? "DARAJA" : null,
					],
				);
			}

			for (const event of [
				{
					id: EVT,
					type: "payment_intent.succeeded",
					data: { ok: true },
					objectType: "payment_intent",
					objectId: INTENT[0],
					idempotencyKey: "seed-pi-succeeded",
					deliveryCount: 2,
					successful: 1,
					failed: 1,
					lastStatus: "FAILED",
					lastDeliveredAt: at(95 * MINUTE),
					createdAt: at(2 * HOUR),
				},
				{
					id: EVT_FAILED,
					type: "payment_intent.payment_failed",
					data: { ok: false },
					objectType: "payment_intent",
					objectId: INTENT[1],
					idempotencyKey: "seed-pi-failed",
					deliveryCount: 1,
					successful: 1,
					failed: 0,
					lastStatus: "SUCCEEDED",
					lastDeliveredAt: at(95 * MINUTE + 2 * SECOND),
					createdAt: at(2 * HOUR + SECOND),
				},
				{
					id: EVT_NO_OBJECT,
					type: "customer.created",
					data: { hello: "world" },
					objectType: null,
					objectId: null,
					idempotencyKey: "seed-customer-created",
					deliveryCount: 0,
					successful: 0,
					failed: 0,
					lastStatus: null,
					lastDeliveredAt: null,
					createdAt: at(2 * HOUR + 2 * SECOND),
				},
				{
					id: EVT_CUSTOMER,
					type: "customer.updated",
					data: { updated: true },
					objectType: "customer",
					objectId: ownerId.slice("cus_".length),
					idempotencyKey: "seed-customer-updated",
					deliveryCount: 0,
					successful: 0,
					failed: 0,
					lastStatus: null,
					lastDeliveredAt: null,
					createdAt: at(2 * HOUR + 3 * SECOND),
				},
			]) {
				await kit.pool.query(
					`insert into events
					 (id, type, data, object_type, object_id, api_version, idempotency_key,
					  delivery_count, successful_deliveries, failed_deliveries,
					  last_delivery_status, last_delivered_at, created_at)
					 values ($1, $2, $3::jsonb, $4, $5, '2026-11-26', $6, $7, $8, $9, $10, $11, $12)`,
					[
						event.id,
						event.type,
						JSON.stringify(event.data),
						event.objectType,
						event.objectId,
						event.idempotencyKey,
						event.deliveryCount,
						event.successful,
						event.failed,
						event.lastStatus,
						event.lastDeliveredAt,
						event.createdAt,
					],
				);
			}

			for (const endpoint of [
				{
					id: WE_ACTIVE,
					url: "https://hooks.example.test/active",
					description: "the active one",
					active: true,
					deleted: false,
					secretSealed: "sealed-for-test",
					createdAt: at(4 * HOUR),
				},
				{
					id: WE_INACTIVE,
					url: "https://hooks.example.test/inactive",
					description: "the paused one",
					active: false,
					deleted: false,
					secretSealed: "sealed-for-test",
					createdAt: at(4 * HOUR + MINUTE),
				},
				{
					id: WE_DELETED,
					url: "https://hooks.example.test/deleted",
					description: "the deleted one",
					active: true,
					deleted: true,
					secretSealed: "sealed-for-test",
					createdAt: at(4 * HOUR + 2 * MINUTE),
				},
			]) {
				await kit.pool.query(
					`insert into webhook_endpoints
					 (id, url, description, enabled_events, is_active, api_version,
					  deleted, deleted_at, secret_sealed, created_at, updated_at)
					 values ($1, $2, $3, $4::jsonb, $5, '2026-11-26', $6, $7, $9, $8, $8)`,
					[
						endpoint.id,
						endpoint.url,
						endpoint.description,
						JSON.stringify(["payment_intent.succeeded"]),
						endpoint.active,
						endpoint.deleted,
						endpoint.deleted ? at(5 * HOUR) : null,
						endpoint.createdAt,
						endpoint.secretSealed,
					],
				);
			}

			for (const delivery of [
				{
					id: WHD[0],
					endpoint: WE_ACTIVE,
					event: EVT,
					statusCode: 200,
					responseBody: '{"received":true}',
					responseTimeMs: 30,
					error: null,
					status: "SUCCEEDED",
					attempts: 1,
					deliveredAt: at(90 * MINUTE + SECOND),
					trigger: "SYSTEM",
					createdAt: at(90 * MINUTE),
					payload: { event: "payment_intent.succeeded" },
				},
				{
					id: WHD[1],
					endpoint: WE_ACTIVE,
					event: EVT,
					statusCode: 502,
					responseBody: null,
					responseTimeMs: null,
					error: "upstream connect error or timeout",
					status: "FAILED",
					attempts: 2,
					deliveredAt: null,
					trigger: "RETRY",
					createdAt: at(90 * MINUTE + SECOND),
					payload: { type: "payment_intent.succeeded" },
				},
				{
					id: WHD[2],
					endpoint: WE_DELETED,
					event: EVT_FAILED,
					statusCode: 200,
					responseBody: '{"received":true}',
					responseTimeMs: 25,
					error: null,
					status: "SUCCEEDED",
					attempts: 1,
					deliveredAt: at(90 * MINUTE + 3 * SECOND),
					trigger: "MANUAL",
					createdAt: at(90 * MINUTE + 2 * SECOND),
					payload: { event: "payment_intent.succeeded" },
				},
			]) {
				await kit.pool.query(
					`insert into webhook_deliveries
					 (id, endpoint_id, event_id, url, payload, headers, status_code,
					  response_body, response_time_ms, error, status, attempts,
					  delivered_at, trigger, created_at, updated_at)
					 values ($1, $2, $3, $4, $5::jsonb, $6::jsonb, $7, $8, $9, $10,
					         $11::webhook_event_status, $12, $13, $14::webhook_trigger, $15, $15)`,
					[
						delivery.id,
						delivery.endpoint,
						delivery.event,
						"https://hooks.example.test/active",
						JSON.stringify(delivery.payload),
						JSON.stringify({
							"x-senly-event": "payment_intent.succeeded",
							"x-senly-signature": "t=1,v1=abc",
						}),
						delivery.statusCode,
						delivery.responseBody,
						delivery.responseTimeMs,
						delivery.error,
						delivery.status,
						delivery.attempts,
						delivery.deliveredAt,
						delivery.trigger,
						delivery.createdAt,
					],
				);
			}

			ctx = {
				adapter: kit.adapter,
				internalAdapter: kit.internalAdapter,
				paymentRegistry: MPESA_REGISTRY,
			};
		}, 180_000);

		afterAll(async () => {
			await kit?.teardown();
		});

		it("filters the intent list by status and answers the SDK's hasMore", async () => {
			const page = await readPaymentIntents(
				ctx,
				paymentIntentListQuerySchema.parse({ status: "FAILED" }),
			);

			expect(page.hasMore).toBe(false);
			expect(page.data).toHaveLength(1);
			expect(page.data[0]?.id).toBe(`pi_${INTENT[1]}`);
			expect(page.data[0]?.status).toBe("FAILED");
			expect(page.data[0]?.amount).toBe(INTENT_AMOUNT[1]);
			expect(page.data[0]?.customerId).toBe(ownerId);
		});

		it("names each intent's customer and carries its phone", async () => {
			const page = await readPaymentIntents(
				ctx,
				paymentIntentListQuerySchema.parse({}),
			);
			expect(page.data[0]?.customerName).toBe("Ada Lovelace");
			expect(page.data[0]?.phoneNumber).toBe("07••••0001");
		});

		it("names each transaction's customer and carries its provider reference", async () => {
			const page = await readTransactions(
				ctx,
				transactionListQuerySchema.parse({}),
			);
			const oldest = page.data.find((row) => row.id === `txn_${TXN[0]}`);
			expect(oldest?.customerName).toBe("Ada Lovelace");
			expect(oldest?.providerReference).toBe("DAR-REF-0000");
		});

		it("counts each endpoint's events and its failed deliveries in the last 24 hours", async () => {
			const page = await readWebhookEndpoints(
				ctx,
				webhookEndpointListQuerySchema.parse({}),
				at(2 * HOUR),
			);
			const active = page.data.find((row) => row.id === `we_${WE_ACTIVE}`);
			const inactive = page.data.find((row) => row.id === `we_${WE_INACTIVE}`);
			expect(active?.enabledEventCount).toBe(1);
			expect(active?.failedDeliveries24h).toBe(1);
			expect(inactive?.failedDeliveries24h).toBe(0);
			expect(active?.totalDeliveries24h).toBe(2);
			expect(inactive?.totalDeliveries24h).toBe(0);
			expect(active?.pendingRetries).toBe(0);
			expect(active?.lastDelivery).toEqual({
				id: `whd_${WHD[1]}`,
				status: "FAILED",
				statusCode: 502,
				at: at(90 * MINUTE + SECOND).toISOString(),
			});
			expect(inactive?.lastDelivery).toBeNull();
			const later = await readWebhookEndpoints(
				ctx,
				webhookEndpointListQuerySchema.parse({}),
				at(30 * HOUR),
			);
			expect(
				later.data.find((row) => row.id === `we_${WE_ACTIVE}`)
					?.failedDeliveries24h,
			).toBe(0);
		});

		it("cuts the deliveries list at createdAfter and ends the walk there", async () => {
			const windowed = await readWebhookDeliveries(
				ctx,
				deliveryListQuerySchema.parse({
					limit: 2,
					createdAfter: at(90 * MINUTE + SECOND).toISOString(),
				}),
			);
			expect(windowed.data.map((row) => row.id)).toEqual([
				`whd_${WHD[2]}`,
				`whd_${WHD[1]}`,
			]);
			expect(windowed.hasMore).toBe(false);
			const narrow = await readWebhookDeliveries(
				ctx,
				deliveryListQuerySchema.parse({
					limit: 1,
					createdAfter: at(90 * MINUTE + SECOND).toISOString(),
				}),
			);
			expect(narrow.data.map((row) => row.id)).toEqual([`whd_${WHD[2]}`]);
			expect(narrow.hasMore).toBe(true);
		});

		it("walks the intent list with startingAfter into older rows and back", async () => {
			const first = await readPaymentIntents(
				ctx,
				paymentIntentListQuerySchema.parse({ limit: 2 }),
			);

			expect(first.hasMore).toBe(true);
			expect(first.data.map((row) => row.id)).toEqual([
				`pi_${INTENT[3]}`,
				`pi_${INTENT[2]}`,
			]);

			const cursor = first.data[1]?.id;
			if (cursor === undefined) throw new Error("first page was short");

			const older = await readPaymentIntents(
				ctx,
				paymentIntentListQuerySchema.parse({ limit: 2, startingAfter: cursor }),
			);

			expect(older.data[0]?.id).toBe(`pi_${INTENT[1]}`);
			expect(older.hasMore).toBe(false);

			const back = await readPaymentIntents(
				ctx,
				paymentIntentListQuerySchema.parse({
					limit: 2,
					endingBefore: older.data[0]?.id,
				}),
			);
			expect(back.data).toEqual(first.data);
			expect(back.hasMore).toBe(false);
		});

		it("uses only the configured network and settled asset to allow refunds", async () => {
			const configured = (
				assetId: string,
				refunds: "recorded" | "provider" | "none",
				partialRefunds: boolean,
				step = 100n,
				decimals = 2,
				externalReversals = true,
			): DomainContext => ({
				...ctx,
				paymentRegistry: {
					...MPESA_REGISTRY,
					has: (provider, clock) => provider === "DARAJA" && clock === null,
					adapter: () => ({
						describe: () => ({
							refunds,
							partialRefunds,
							networks: [
								{
									id: "mpesa",
									externalReversals,
									assets: [
										{ id: assetId, symbol: "KES", unit: "KES", step, decimals },
									],
								},
							],
						}),
					}),
				},
			});
			const id = `pi_${INTENT[0]}`;
			const read = (...args: Parameters<typeof configured>) =>
				readPaymentIntentDetail(configured(...args), id);
			const registered = configured("KES", "provider", true);
			const page = await readPaymentIntents(
				registered,
				paymentIntentListQuerySchema.parse({}),
			);
			expect(page.data.find((row) => row.id === id)?.supportsRefunds).toBe(
				true,
			);
			expect((await readRefundTarget(registered, id))?.mode).toBe("provider");
			expect(
				await readRefundTarget(
					{
						...registered,
						internalAdapter: {
							...registered.internalAdapter,
							findPaymentIntentPayer: async () => ({ provider: "OTHER" }),
						},
					},
					id,
				),
			).toBeNull();
			expect(
				(await read("KES", "provider", true, 15n, 3)).refundTarget?.step,
			).toBe(3);
			expect(
				(await read("KES", "provider", true, 100n, 2, false)).refundTarget
					?.externalReversal,
			).toBe(false);
			expect((await read("USD", "provider", true)).refundTarget).toBeNull();
			expect((await read("KES", "none", true)).refundTarget).toBeNull();
			expect((await read("KES", "recorded", false)).refundTarget).toMatchObject(
				{ mode: "recorded", partialRefunds: false, externalReversal: false },
			);
			expect((await read("KES", "provider", true)).refundTarget).toMatchObject({
				mode: "provider",
				step: 100,
				partialRefunds: true,
				externalReversal: true,
			});
		});

		it("joins the intent detail: timeline events, transactions, no refunds", async () => {
			const detail = await readPaymentIntentDetail(ctx, `pi_${INTENT[0]}`);

			expect(detail.intent.id).toBe(`pi_${INTENT[0]}`);
			expect(detail.intent.status).toBe("SUCCEEDED");
			expect(detail.refundTarget).toBeNull();
			expect(detail.intent.completedAt).not.toBeNull();
			expect(detail.intent.currency).toBe("KES");
			expect(detail.attempts[0]?.payer?.display).toBe("07••••0001");

			expect(detail.events).toHaveLength(1);
			expect(detail.events[0]?.type).toBe("payment_intent.succeeded");
			expect(detail.events[0]?.objectId).toBe(INTENT[0]);

			expect(detail.transactions).toHaveLength(2);
			expect(detail.transactions.map((row) => row.id)).toEqual([
				`txn_${TXN[3]}`,
				`txn_${TXN[0]}`,
			]);

			expect(detail.refunds).toEqual([]);
			expect(detail.invoice).toBeNull();
			expect(detail.checkoutSessionId).toBeNull();
		});

		it("keeps a hosted reference separate from chain facts and payment actions", async () => {
			const id = uuid("1901");
			const createdAt = at(5 * HOUR);
			await kit.pool.query(
				`insert into payment_intents
				 (id, customer_id, amount, currency, status, created_at, updated_at)
				 select $1, customer_id, 2500, 'USD', 'PROCESSING', $2, $2 from payment_intents where id = $3`,
				[id, createdAt, INTENT[0]],
			);
			await kit.pool.query(
				`insert into payment_attempts
				 (id, payment_intent_id, provider, network, account, flow, status, provider_reference,
				  amount, currency, asset_id, asset_symbol, asset_decimals, asset_unit, asset_amount,
				  asset_amount_received, raw, next_action, created_at, updated_at)
				 values ($1, $1, 'gateway', 'card', 'studio', 'HOSTED', 'PENDING', 'order-42',
				  2500, 'USD', 'USD', 'USD', 2, 'USD', 2500, 2500, $2, $3, $4, $4)`,
				[
					id,
					JSON.stringify({
						transaction: "txn-42",
						sender: "private",
						explorer_url: "https://example.org",
					}),
					JSON.stringify({ type: "popup", accessCode: "secret" }),
					createdAt,
				],
			);
			await kit.pool.query(
				`insert into payment_attempts
				 (id, payment_intent_id, provider, network, account, flow, status, amount, currency,
				  asset_id, asset_symbol, asset_decimals, asset_unit, asset_amount, created_at, updated_at)
				 select gen_random_uuid(), $1, 'old', 'phone', 'studio', 'PUSH_PROMPT', 'FAILED',
				  2500, 'USD', 'USD', 'USD', 2, 'USD', 2500, $2::timestamp - n * interval '1 minute', $2
				 from generate_series(1, $3::int) n`,
				[id, createdAt, DETAIL_RELATED_LIMIT],
			);
			const detail = await readPaymentIntentDetail(ctx, `pi_${id}`);
			expect(detail.attempts.at(-1)).toMatchObject({
				providerReference: "order-42",
				payer: null,
				transactionHash: null,
				disputeFacts: null,
				paymentLine: { text: "order-42", explorerUrl: null },
			});
			expect(JSON.stringify(detail.attempts)).not.toContain("secret");
			expect(detail.attemptsTruncated).toBe(true);
			expect(detail.attempts).toHaveLength(DETAIL_RELATED_LIMIT);
			await kit.pool.query(
				`update payment_attempts set status = 'SUCCEEDED', provider_reference = 'first-success', raw = $2
				 where id = (select id from payment_attempts where payment_intent_id = $1 order by created_at limit 1)`,
				[
					id,
					JSON.stringify({
						checkout_request_id: "first-success",
						merchant_request_id: "request-1",
						configured_charge: "sealed-action",
					}),
				],
			);
			const retried = await readPaymentIntentDetail(ctx, `pi_${id}`);
			expect(retried.attempts[0]?.providerReference).toBe("first-success");
			expect(retried.attempts.at(-1)?.providerReference).toBe("order-42");
			expect(retried.intent.providerMetadata).toMatchObject({
				merchant_request_id: "request-1",
			});
			expect(JSON.stringify(retried)).not.toContain("sealed-action");
		});

		it("reads a chain attempt's transaction hash, links it to the network's explorer and shows the receiving address the buyer was given", async () => {
			const chainIntent = uuid("1900");
			const hash = `0x${"ab".repeat(32)}`;
			const createdAt = at(5 * HOUR);
			const payer = await kit.internalAdapter.createCustomer({
				email: "chain@example.com",
				first_name: "Chain",
				last_name: "Payer",
			});
			await kit.pool.query(
				`insert into payment_intents
				 (id, customer_id, amount, currency, status, description, completed_at, created_at, updated_at)
				 values ($1, $2, 770, 'USD', 'SUCCEEDED', 'chain intent', $3, $3, $3)`,
				[chainIntent, payer.id.slice("cus_".length), createdAt],
			);
			await kit.pool.query(
				`insert into payment_attempts
				 (id, payment_intent_id, provider, network, account, flow, status,
				  payer_type, payer_identifier, amount, currency,
				  asset_id, asset_symbol, asset_decimals, asset_unit, asset_amount,
				  raw, next_action, created_at, updated_at)
				 values ($1, $1, 'EVM', 'base', '0x2222222222222222222222222222222222222222',
				  'PAYER_TRANSFER', 'SUCCEEDED', 'address',
				  '0x70997970C51812dc3A010C7d01b50e0d17dc79C8', 770, 'USD',
				  'eip155:8453/erc20:0xusdc', 'USDC', 6, 'USD', 7700000,
				  $2::jsonb, $3::jsonb, $4, $4)`,
				[
					chainIntent,
					JSON.stringify({
						receipt: `${hash}:0`,
						transaction: hash,
						explorer_url: "https://untrusted.example",
					}),
					JSON.stringify({
						type: "send_transfer",
						network: "base",
						asset_id: "eip155:8453/erc20:0xusdc",
						recipient: "0x2222222222222222222222222222222222222222",
						amount: "7700000",
						payment_uri: null,
						reference: null,
						expires_at: null,
					}),
					createdAt,
				],
			);
			const withoutExplorer = await readPaymentIntentDetail(
				ctx,
				`pi_${chainIntent}`,
			);
			expect(withoutExplorer.attempts[0]?.paymentLine?.explorerUrl).toBeNull();
			const detail = await readPaymentIntentDetail(
				{
					...ctx,
					paymentRegistry: {
						...MPESA_REGISTRY,
						networkMeta: (_provider, network) =>
							network === "base"
								? {
										name: "Base",
										explorerTxTemplate: "https://basescan.org/tx/{tx}",
									}
								: null,
					},
				},
				`pi_${chainIntent}`,
			);
			expect(detail.attempts[0]).toMatchObject({
				payer: {
					type: "address",
					display: "0x70997970C51812dc3A010C7d01b50e0d17dc79C8",
				},
				receivingAddress: "0x2222222222222222222222222222222222222222",
				transactionHash: hash,
				paymentLine: {
					text: `Base ${hash}`,
					explorerUrl: `https://basescan.org/tx/${hash}`,
				},
			});
		});

		it("keeps each transaction tied to its own attempt across providers and retries", async () => {
			const id = uuid("1910");
			const buyer = await kit.internalAdapter.createCustomer({
				email: "retry@example.com",
				first_name: "Studio",
				last_name: "Buyer",
			});
			const customer = buyer.id.slice("cus_".length);
			await kit.pool.query(
				`insert into payment_intents (id, customer_id, amount, currency, status, completed_at, created_at, updated_at)
				 values ($1, $2, 700, 'USD', 'SUCCEEDED', $3, $3, $3)`,
				[id, customer, at(6 * HOUR)],
			);
			const flows = [
				"HOSTED",
				"POPUP",
				"PAYER_TRANSFER",
				"UNSOLICITED",
			] as const;
			for (const [i, flow] of flows.entries()) {
				const key = uuid(String(1911 + i));
				const gateway = i === 0 ? "paystack" : "other";
				const ref = `ORDER0000${i}`;
				const time = at(6 * HOUR + i * MINUTE);
				await kit.pool.query(
					`insert into payment_attempts (id, payment_intent_id, provider, network, account, flow, status,
					  provider_reference, amount, currency, asset_id, asset_symbol, asset_decimals, asset_unit,
					  asset_amount, payer_type, payer_identifier, created_at, updated_at)
					 values ($1, $2, $3, 'checkout', 'studio', $4, $5, $6, 700, 'USD', 'USD', 'USD', 2, 'USD',
					  700, $7, $8, $9, $9)`,
					[
						key,
						id,
						gateway,
						flow,
						i === 3 ? "SUCCEEDED" : "FAILED",
						ref,
						i === 2 ? "address" : null,
						i === 2 ? "0x1234567890" : null,
						time,
					],
				);
				await kit.pool.query(
					`insert into transactions (id, customer_id, payment_intent_id, amount, currency, type, status,
					  provider, provider_reference, created_at, updated_at)
					 values ($1, $2, $3, 700, $8, 'PAYMENT', $4, $5, $6, $7, $7)`,
					[
						key,
						customer,
						id,
						i === 3 ? "COMPLETED" : "FAILED",
						gateway,
						ref,
						time,
						i === 0 ? "JPY" : "USD",
					],
				);
			}
			await kit.pool.query(
				`update payment_intents set latest_attempt_id = $1 where id = $2`,
				[uuid("1914"), id],
			);
			await kit.pool.query(
				`insert into provider_callbacks
				 (currency, id, provider, route, kind, headers, outcome, provider_reference, payment_intent_id, created_at, updated_at)
				 values ('USD', $1, 'other', '/callbacks/other', 'stk', '{}', 'processed', 'ORDER00001', $2, $3, $3)`,
				[uuid("1915"), id, at(7 * HOUR)],
			);
			const page = await readTransactions(
				ctx,
				transactionListQuerySchema.parse({}),
			);
			for (const [i, flow] of flows.entries()) {
				const transaction = page.data.find(
					(row) => row.id === `txn_${uuid(String(1911 + i))}`,
				);
				expect(transaction).toMatchObject({
					channel: flow.toLowerCase(),
					callbackId: i === 1 ? `pcb_${uuid("1915")}` : null,
					phoneNumber: null,
					receiptNumber: null,
					currency: i === 0 ? "JPY" : "USD",
				});
			}
		});

		it("answers the transaction detail with one balanced ledger group", async () => {
			const detail = await readTransactionDetail(ctx, `txn_${TXN[0]}`);

			expect(detail.transaction.id).toBe(`txn_${TXN[0]}`);
			expect(detail.transaction.type).toBe("PAYMENT");
			expect(detail.transaction.providerReference).toBe("DAR-REF-0000");
			expect(detail.transaction.currency).toBe("KES");

			expect(detail.ledger).toHaveLength(2);
			expect(detail.ledger[0]?.entryGroupId).toBe(GROUP[0]);
			expect(detail.ledger[1]?.entryGroupId).toBe(GROUP[0]);

			const byAccount = [...detail.ledger].sort((a, b) =>
				a.account.localeCompare(b.account),
			);
			expect(byAccount.map((leg) => leg.account)).toEqual([
				"PROVIDER_CLEARING",
				"REVENUE",
			]);
			expect(byAccount.map((leg) => leg.direction)).toEqual([
				"DEBIT",
				"CREDIT",
			]);
			expect(byAccount[0]?.amount).toBe(byAccount[1]?.amount);
			expect(byAccount[0]?.sourceId).toBe(INTENT[0]);
		});

		it("refuses a malformed transaction id and a well-formed missing one", async () => {
			const malformed = await rejection(() =>
				readTransactionDetail(ctx, "txn_not-a-uuid"),
			);
			expect(malformed.code).toBe("unknown_transaction");

			const missing = await rejection(() =>
				readTransactionDetail(ctx, `txn_${uuid("dead")}`),
			);
			expect(missing.code).toBe("unknown_transaction");
		});

		it("answers the event detail with its deliveries newest first", async () => {
			const detail = await readEventDetail(ctx, `evt_${EVT}`);

			expect(detail.event.id).toBe(`evt_${EVT}`);
			expect(detail.event.apiVersion).toBe("2026-11-26");
			expect(detail.event.lastDeliveryStatus).toBe("FAILED");

			expect(detail.deliveries).toHaveLength(2);
			expect(detail.deliveries.map((row) => row.id)).toEqual([
				`whd_${WHD[1]}`,
				`whd_${WHD[0]}`,
			]);
			expect(detail.deliveries.map((row) => row.statusCode)).toEqual([
				502, 200,
			]);
			expect(detail.deliveries.map((row) => row.attempts)).toEqual([2, 1]);
			expect(detail.event.causedBy.kind).toBe("system");
		});

		it("lists the endpoints that received no delivery with the reason", async () => {
			const detail = await readEventDetail(ctx, `evt_${EVT}`);
			const skipped = Object.fromEntries(
				detail.skippedEndpoints.map((endpoint) => [
					endpoint.id,
					endpoint.reason,
				]),
			);
			expect(skipped[`we_${WE_INACTIVE}`]).toBe("created_after");
			expect(skipped[`we_${WE_ACTIVE}`]).toBeUndefined();
		});

		it("derives each event's customer, object label and cause from its stored data", async () => {
			const page = await readEvents(ctx, eventListQuerySchema.parse({}));

			const customer = page.data.find(
				(row) => row.id === `evt_${EVT_CUSTOMER}`,
			);
			expect(customer?.customerId).toBe(ownerId);
			expect(customer?.customerName).toBe("Ada Lovelace");
			expect(customer?.causedBy).toEqual({
				kind: "system",
				method: null,
				route: null,
				requestId: null,
			});
			const intent = page.data.find((row) => row.id === `evt_${EVT}`);
			expect(intent?.customerId).toBeNull();
			expect(intent?.objectLabel).toBeNull();
		});

		it("keeps an object-less event on the list with null object fields", async () => {
			const page = await readEvents(ctx, eventListQuerySchema.parse({}));

			const bare = page.data.find((row) => row.id === `evt_${EVT_NO_OBJECT}`);
			expect(bare?.type).toBe("customer.created");
			expect(bare?.objectType).toBeNull();
			expect(bare?.objectId).toBeNull();
		});

		it("walks the event list with startingAfter into older rows", async () => {
			const first = await readEvents(
				ctx,
				eventListQuerySchema.parse({ limit: 2 }),
			);
			expect(first.data.map((row) => row.id)).toEqual([
				`evt_${EVT_CUSTOMER}`,
				`evt_${EVT_NO_OBJECT}`,
			]);
			expect(first.hasMore).toBe(true);

			const second = await readEvents(
				ctx,
				eventListQuerySchema.parse({
					limit: 1,
					startingAfter: `evt_${EVT_NO_OBJECT}`,
				}),
			);
			expect(second.data.map((row) => row.id)).toEqual([`evt_${EVT_FAILED}`]);
			expect(second.hasMore).toBe(true);

			const last = await readEvents(
				ctx,
				eventListQuerySchema.parse({
					limit: 1,
					startingAfter: `evt_${EVT_FAILED}`,
				}),
			);
			expect(last.data.map((row) => row.id)).toEqual([`evt_${EVT}`]);
			expect(last.hasMore).toBe(false);
		});

		it("answers the adjacent newer events before an endingBefore cursor", async () => {
			const newer = await readEvents(
				ctx,
				eventListQuerySchema.parse({ limit: 1, endingBefore: `evt_${EVT}` }),
			);

			expect(newer.data.map((row) => row.id)).toEqual([`evt_${EVT_FAILED}`]);
			expect(newer.hasMore).toBe(true);
		});

		it("filters the endpoint list by active, excluding inactive rows", async () => {
			const active = await readWebhookEndpoints(
				ctx,
				webhookEndpointListQuerySchema.parse({ active: true }),
				at(2 * HOUR),
			);

			expect(active.data).toHaveLength(1);
			expect(active.data[0]?.id).toBe(`we_${WE_ACTIVE}`);
			expect(active.data[0]?.isActive).toBe(true);
			expect(active.data[0]?.url).toBe("https://hooks.example.test/active");

			const all = await readWebhookEndpoints(
				ctx,
				webhookEndpointListQuerySchema.parse({}),
				at(2 * HOUR),
			);
			expect(all.data.map((row) => row.id).sort()).toEqual([
				`we_${WE_ACTIVE}`,
				`we_${WE_INACTIVE}`,
			]);
		});

		it("scopes the deliveries list to one endpoint, newest first", async () => {
			const page = await readWebhookDeliveries(
				ctx,
				deliveryListQuerySchema.parse({ endpointId: `we_${WE_ACTIVE}` }),
			);

			expect(page.data.map((row) => row.id)).toEqual([
				`whd_${WHD[1]}`,
				`whd_${WHD[0]}`,
			]);
			for (const row of page.data) {
				expect(row.endpointId).toBe(`we_${WE_ACTIVE}`);
			}
			expect(page.data[0]?.eventType).toBe("payment_intent.succeeded");
			expect(page.data[1]?.eventType).toBeNull();
		});

		it("flanks a delivery with its event and endpoint, parsed", async () => {
			const detail = await readWebhookDeliveryDetail(ctx, `whd_${WHD[0]}`);

			expect(detail.delivery.id).toBe(`whd_${WHD[0]}`);
			expect(detail.delivery.statusCode).toBe(200);
			expect(detail.delivery.responseTimeMs).toBe(30);
			expect(detail.delivery.responseBody).toBe('{"received":true}');
			expect(detail.delivery.headers).toEqual({
				"x-senly-event": "payment_intent.succeeded",
				"x-senly-signature": "t=1,v1=abc",
			});
			expect(detail.delivery.payload).toEqual({
				event: "payment_intent.succeeded",
			});

			expect(detail.event?.id).toBe(`evt_${EVT}`);
			expect(detail.endpoint?.id).toBe(`we_${WE_ACTIVE}`);
		});

		it("answers a delivery whose endpoint was deleted with a null endpoint", async () => {
			const detail = await readWebhookDeliveryDetail(ctx, `whd_${WHD[2]}`);

			expect(detail.delivery.id).toBe(`whd_${WHD[2]}`);
			expect(detail.endpoint).toBeNull();
			expect(detail.event?.id).toBe(`evt_${EVT_FAILED}`);
		});

		it("widens the customer detail with its transactions newest first", async () => {
			const detail = await readCustomerDetail(ctx, ownerId);

			expect(detail.transactions).toHaveLength(4);
			expect(detail.transactions.map((row) => row.id)).toEqual([
				`txn_${TXN[3]}`,
				`txn_${TXN[2]}`,
				`txn_${TXN[1]}`,
				`txn_${TXN[0]}`,
			]);
			expect(detail.transactions[0]?.type).toBe("PAYMENT");
			expect(detail.transactions[0]?.amount).toBe(TXN_AMOUNT[3]);
			expect(detail.transactions[0]?.currency).toBe("KES");
		});

		it("lists the events that reference the customer on its detail", async () => {
			const detail = await readCustomerDetail(ctx, ownerId);
			expect(detail.events.map((event) => event.id)).toEqual([
				`evt_${EVT_CUSTOMER}`,
			]);
			expect(detail.events[0]?.type).toBe("customer.updated");
		});
	},
);
