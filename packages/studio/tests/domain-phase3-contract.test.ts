import { describe, expect, it } from "vitest";

import {
	benefitGrantIdSchema,
	benefitIdSchema,
	customerDetailSchema,
	decodeBenefitGrantListQuery,
	decodeBenefitListQuery,
	decodeDeliveryListQuery,
	decodeEventListQuery,
	decodePaymentIntentListQuery,
	decodePaymentMethodListQuery,
	decodeReceiptListQuery,
	decodeTransactionListQuery,
	decodeWebhookEndpointListQuery,
	deliverySummarySchema,
	domainErrorCodeSchema,
	domainOpSchema,
	encodeBenefitGrantListQuery,
	encodeBenefitListQuery,
	encodeDeliveryListQuery,
	encodeEventListQuery,
	encodePaymentIntentListQuery,
	encodePaymentMethodListQuery,
	encodeReceiptListQuery,
	encodeTransactionListQuery,
	encodeWebhookEndpointListQuery,
	paymentIntentIdSchema,
	paymentMethodIdSchema,
	receiptIdSchema,
	transactionIdSchema,
	webhookDeliveryDetailSchema,
	webhookEndpointIdSchema,
} from "../src/lanes/domain/contract";
import type { WebhookEndpointSummary } from "../src/lanes/domain/contract";
import {
	DOMAIN_ERROR_STATUS,
	StudioDomainError,
} from "../src/lanes/domain/errors";
import { retryWebhookDelivery } from "../src/lanes/domain/write";
import type { DomainWriteCallable } from "../src/lanes/domain/write";

const INTENT_ID = "pi_01234567-89ab-cdef-0123-456789abcdef";
const EVENT_ID = "evt_01234567-89ab-cdef-0123-456789abcdef";
const ENDPOINT_ID = "we_01234567-89ab-cdef-0123-456789abcdef";
const DELIVERY_ID = "whd_01234567-89ab-cdef-0123-456789abcdef";
const CUSTOMER_ID = "cus_01234567-89ab-cdef-0123-456789abcdef";
const RECEIPT_ID = "01234567-89ab-cdef-0123-456789abcdef";
const PAYMENT_METHOD_ID = "pm_01234567-89ab-cdef-0123-456789abcdef";
const BENEFIT_ID = "ben_01234567-89ab-cdef-0123-456789abcdef";
const GRANT_ID = "bgr_01234567-89ab-cdef-0123-456789abcdef";

const rejection = async (
	run: () => Promise<unknown>,
): Promise<StudioDomainError> => {
	const failure = await run().then(
		() => null,
		(error: unknown) => error,
	);
	expect(failure).toBeInstanceOf(StudioDomainError);
	return failure as StudioDomainError;
};

/** Typed as the schema's own key so the fixture can't drift from the contract. */
const payloadContractKey: keyof WebhookEndpointSummary = "eventShape";
describe("phase 3 id shapes", () => {
	it("accepts only a pi_-prefixed uuid as a payment intent id", () => {
		expect(paymentIntentIdSchema.safeParse(INTENT_ID).success).toBe(true);
		// A wrong prefix is a caller error the lane can name, not a uuid parse failure in the driver.
		expect(
			paymentIntentIdSchema.safeParse(
				"txn_01234567-89ab-cdef-0123-456789abcdef",
			).success,
		).toBe(false);
		expect(
			paymentIntentIdSchema.safeParse("01234567-89ab-cdef-0123-456789abcdef")
				.success,
		).toBe(false);
	});

	it("keeps each resource's prefix to itself", () => {
		expect(transactionIdSchema.safeParse(INTENT_ID).success).toBe(false);
		expect(webhookEndpointIdSchema.safeParse(DELIVERY_ID).success).toBe(false);
	});

	it("accepts only a bare uuid as a receipt id", () => {
		expect(receiptIdSchema.safeParse(RECEIPT_ID).success).toBe(true);
		expect(receiptIdSchema.safeParse(RECEIPT_ID.toUpperCase()).success).toBe(
			true,
		);
		expect(receiptIdSchema.safeParse(`rcpt_${RECEIPT_ID}`).success).toBe(false);
		expect(receiptIdSchema.safeParse("SLK4ABCD12").success).toBe(false);
	});

	it("accepts only a pm_-prefixed uuid as a payment method id", () => {
		expect(paymentMethodIdSchema.safeParse(PAYMENT_METHOD_ID).success).toBe(
			true,
		);
		expect(paymentMethodIdSchema.safeParse(CUSTOMER_ID).success).toBe(false);
		expect(
			paymentMethodIdSchema.safeParse(PAYMENT_METHOD_ID.slice("pm_".length))
				.success,
		).toBe(false);
	});

	it("accepts only a ben_ or bgr_-prefixed uuid as a benefit or grant id", () => {
		expect(benefitIdSchema.safeParse(BENEFIT_ID).success).toBe(true);
		expect(benefitGrantIdSchema.safeParse(GRANT_ID).success).toBe(true);
		expect(benefitIdSchema.safeParse(GRANT_ID).success).toBe(false);
		expect(benefitGrantIdSchema.safeParse(BENEFIT_ID).success).toBe(false);
		expect(benefitIdSchema.safeParse("ben_123").success).toBe(false);
	});
});

describe("phase 3 list queries", () => {
	it("parses a payment intent query off the wire", () => {
		const parsed = decodePaymentIntentListQuery(
			new URLSearchParams(`limit=50&status=FAILED&starting_after=${INTENT_ID}`),
		);
		expect(parsed.success).toBe(true);
		if (!parsed.success) throw new Error("expected the query to parse");
		expect(parsed.data).toEqual({
			limit: 50,
			status: "FAILED",
			startingAfter: INTENT_ID,
		});
	});

	it("refuses both cursors at once", () => {
		const parsed = decodePaymentIntentListQuery(
			new URLSearchParams(
				`starting_after=${INTENT_ID}&ending_before=${INTENT_ID}`,
			),
		);
		expect(parsed.success).toBe(false);
		if (parsed.success) throw new Error("expected both cursors to be refused");
		expect(parsed.error.issues[0]?.message).toContain("mutually exclusive");
	});

	it("round-trips a customer filter through encode and decode", () => {
		const parsed = decodePaymentIntentListQuery(
			new URLSearchParams(
				encodePaymentIntentListQuery({ customer: CUSTOMER_ID }),
			),
		);
		expect(parsed.success).toBe(true);
		if (!parsed.success) throw new Error("expected the query to parse");
		// `limit` gets its default, so a filter-only request still gets a bounded page.
		expect(parsed.data).toEqual({ limit: 50, customer: CUSTOMER_ID });
	});

	it("round-trips every phase 3 list's filters", () => {
		const roundTrip = <T>(
			encode: (query: T) => string,
			decode: (params: URLSearchParams) => { success: boolean },
			query: T,
		): boolean => decode(new URLSearchParams(encode(query))).success;

		// The pairs are hand-written, and one swapped wire name would silently drop a filter.
		expect(
			roundTrip(encodeTransactionListQuery, decodeTransactionListQuery, {
				customer: CUSTOMER_ID,
				status: "PENDING",
				type: "REFUND",
			}),
		).toBe(true);
		expect(
			roundTrip(encodeEventListQuery, decodeEventListQuery, {
				type: "payment_intent.succeeded",
				objectType: "payment_intent",
				objectId: INTENT_ID,
			}),
		).toBe(true);
		expect(
			roundTrip(
				encodeWebhookEndpointListQuery,
				decodeWebhookEndpointListQuery,
				{ active: false },
			),
		).toBe(true);
		expect(
			roundTrip(encodeDeliveryListQuery, decodeDeliveryListQuery, {
				endpointId: ENDPOINT_ID,
				status: "RETRYING",
			}),
		).toBe(true);

		// An `active` that is neither true nor false is a caller error, not a silently dropped filter.
		expect(
			decodeWebhookEndpointListQuery(new URLSearchParams("active=maybe"))
				.success,
		).toBe(false);
	});

	it("round-trips a receipt query and refuses an unknown match", () => {
		const parsed = decodeReceiptListQuery(
			new URLSearchParams(
				encodeReceiptListQuery({
					limit: 10,
					endingBefore: RECEIPT_ID,
					match: "claimed",
					search: "254712",
				}),
			),
		);
		expect(parsed.success).toBe(true);
		if (!parsed.success) throw new Error("expected the query to parse");
		expect(parsed.data).toEqual({
			limit: 10,
			endingBefore: RECEIPT_ID,
			match: "claimed",
			search: "254712",
		});

		expect(
			decodeReceiptListQuery(new URLSearchParams("match=paid")).success,
		).toBe(false);
		// A blank search is no search, so the encoder drops it.
		expect(encodeReceiptListQuery({ search: "  " })).toBe("");
	});

	it("round-trips a payment method query and refuses an unknown state", () => {
		const parsed = decodePaymentMethodListQuery(
			new URLSearchParams(
				encodePaymentMethodListQuery({
					limit: 10,
					startingAfter: PAYMENT_METHOD_ID,
					customer: CUSTOMER_ID,
					state: "detached",
					search: "0712",
				}),
			),
		);
		expect(parsed.success).toBe(true);
		if (!parsed.success) throw new Error("expected the query to parse");
		expect(parsed.data).toEqual({
			limit: 10,
			startingAfter: PAYMENT_METHOD_ID,
			customer: CUSTOMER_ID,
			state: "detached",
			search: "0712",
		});

		expect(
			decodePaymentMethodListQuery(new URLSearchParams("state=active")).success,
		).toBe(false);
		expect(
			decodePaymentMethodListQuery(
				new URLSearchParams(
					`starting_after=${PAYMENT_METHOD_ID}&ending_before=${PAYMENT_METHOD_ID}`,
				),
			).success,
		).toBe(false);
		expect(encodePaymentMethodListQuery({ search: "  " })).toBe("");
	});

	it("round-trips a benefit query and refuses an unknown type or state", () => {
		const parsed = decodeBenefitListQuery(
			new URLSearchParams(
				encodeBenefitListQuery({
					limit: 10,
					startingAfter: BENEFIT_ID,
					type: "CREDITS",
					state: "deleted",
					search: "api-credits",
				}),
			),
		);
		expect(parsed.success).toBe(true);
		if (!parsed.success) throw new Error("expected the query to parse");
		expect(parsed.data).toEqual({
			limit: 10,
			startingAfter: BENEFIT_ID,
			type: "CREDITS",
			state: "deleted",
			search: "api-credits",
		});

		for (const query of [
			"type=PHYSICAL",
			"state=archived",
			`starting_after=${BENEFIT_ID}&ending_before=${BENEFIT_ID}`,
		]) {
			expect(
				decodeBenefitListQuery(new URLSearchParams(query)).success,
				query,
			).toBe(false);
		}
		expect(encodeBenefitListQuery({ search: "  " })).toBe("");
	});

	it("round-trips a benefit grant query and refuses an unknown status", () => {
		const parsed = decodeBenefitGrantListQuery(
			new URLSearchParams(
				encodeBenefitGrantListQuery({
					limit: 10,
					endingBefore: GRANT_ID,
					status: "REVOKED",
					benefit: BENEFIT_ID,
					customer: CUSTOMER_ID,
					fulfillment: "FAILED",
				}),
			),
		);
		expect(parsed.success).toBe(true);
		if (!parsed.success) throw new Error("expected the query to parse");
		expect(parsed.data).toEqual({
			limit: 10,
			endingBefore: GRANT_ID,
			status: "REVOKED",
			benefit: BENEFIT_ID,
			customer: CUSTOMER_ID,
			fulfillment: "FAILED",
		});

		for (const query of [
			"status=ACTIVE",
			"fulfillment=SENT",
			`benefit=${GRANT_ID}`,
		]) {
			expect(
				decodeBenefitGrantListQuery(new URLSearchParams(query)).success,
				query,
			).toBe(false);
		}
	});

	it("defaults a customer detail's payment methods for older connectors", () => {
		const parsed = customerDetailSchema.parse({
			customer: {
				id: CUSTOMER_ID,
				email: null,
				phoneNumber: null,
				firstName: null,
				lastName: null,
				externalId: null,
				createdAt: "2026-01-01T00:00:00.000Z",
				metadata: null,
			},
			subscriptions: [],
			paymentIntents: [],
			invoices: [],
			transactions: [],
		});
		expect(parsed.paymentMethods).toEqual([]);
	});
});

describe("phase 3 delivery detail shape", () => {
	const detail = () => ({
		delivery: {
			id: DELIVERY_ID,
			endpointId: ENDPOINT_ID,
			eventId: EVENT_ID,
			eventType: "payment_intent.succeeded",
			url: "https://example.com/webhooks",
			status: "FAILED",
			attempts: 3,
			statusCode: null,
			responseTimeMs: null,
			deliveredAt: null,
			nextRetryAt: "2026-09-14T12:00:00.000Z",
			trigger: "SYSTEM",
			createdAt: "2026-09-14T10:00:00.000Z",
			responseBody: null,
			error: "connect ETIMEDOUT",
			headers: { "senly-signature": "t=1,v1=ab" },
			payload: { id: EVENT_ID },
			updatedAt: "2026-09-14T11:00:00.000Z",
		},
		event: {
			id: EVENT_ID,
			type: "payment_intent.succeeded",
			objectType: "payment_intent",
			objectId: INTENT_ID,
			deliveryCount: 2,
			lastDeliveryStatus: "FAILED",
			successfulDeliveries: 0,
			failedDeliveries: 2,
			createdAt: "2026-09-14T10:00:00.000Z",
		},
		endpoint: {
			id: ENDPOINT_ID,
			url: "https://example.com/webhooks",
			description: "Production hook",
			isActive: true,
			[payloadContractKey]: "thin",
			apiVersion: "2026-08-27",
			createdAt: "2026-09-01T00:00:00.000Z",
		},
	});

	it("parses an attempt's facts, payload and headers", () => {
		expect(webhookDeliveryDetailSchema.safeParse(detail()).success).toBe(true);
	});
	it("refuses a status code that is not an integer or null", () => {
		const withTextCode = detail();
		(withTextCode.delivery as Record<string, unknown>).statusCode = "200";
		expect(webhookDeliveryDetailSchema.safeParse(withTextCode).success).toBe(
			false,
		);
	});
});

describe("phase 3 delivery summary carries the event type", () => {
	const summary = (eventType: string | null) => ({
		id: DELIVERY_ID,
		endpointId: ENDPOINT_ID,
		eventId: EVENT_ID,
		eventType,
		url: "https://example.com/webhooks",
		status: "FAILED",
		attempts: 3,
		statusCode: null,
		responseTimeMs: null,
		deliveredAt: null,
		nextRetryAt: "2026-09-14T12:00:00.000Z",
		trigger: "SYSTEM",
		createdAt: "2026-09-14T10:00:00.000Z",
	});

	it("parses a summary whose payload named an event type", () => {
		const parsed = deliverySummarySchema.safeParse(
			summary("payment_intent.succeeded"),
		);
		expect(parsed.success).toBe(true);
		if (!parsed.success) throw new Error("expected the summary to parse");
		expect(parsed.data.eventType).toBe("payment_intent.succeeded");
	});

	it("parses a summary whose payload named none", () => {
		const parsed = deliverySummarySchema.safeParse(summary(null));
		expect(parsed.success).toBe(true);
		if (!parsed.success) throw new Error("expected the summary to parse");
		expect(parsed.data.eventType).toBeNull();
	});
});

describe("phase 3 error codes and ops", () => {
	it("answers every new unknown-resource code with 404", () => {
		expect(domainErrorCodeSchema.parse("unknown_webhook_delivery")).toBe(
			"unknown_webhook_delivery",
		);
		for (const code of [
			"unknown_payment_intent",
			"unknown_transaction",
			"unknown_event",
			"unknown_webhook_endpoint",
			"unknown_webhook_delivery",
			"unknown_receipt",
			"unknown_payment_method",
			"unknown_benefit",
			"unknown_benefit_grant",
		] as const) {
			expect(DOMAIN_ERROR_STATUS[code]).toBe(404);
		}
	});

	it("names a read and a retry per resource, and no mutation of them", () => {
		expect(domainOpSchema.parse("payment_intents.list")).toBe(
			"payment_intents.list",
		);
		expect(domainOpSchema.parse("webhook_deliveries.retry")).toBe(
			"webhook_deliveries.retry",
		);
		expect(domainOpSchema.parse("receipts.list")).toBe("receipts.list");
		expect(domainOpSchema.parse("receipts.get")).toBe("receipts.get");
		for (const action of [
			"list",
			"get",
			"create",
			"update",
			"attach",
			"detach",
			"make_default",
			"delete",
		]) {
			expect(domainOpSchema.parse(`payment_methods.${action}`)).toBe(
				`payment_methods.${action}`,
			);
		}
		for (const action of [
			"list",
			"get",
			"create",
			"update",
			"delete",
			"attach_product",
			"detach_product",
		]) {
			expect(domainOpSchema.parse(`benefits.${action}`)).toBe(
				`benefits.${action}`,
			);
		}
		expect(domainOpSchema.parse("benefit_grants.list")).toBe(
			"benefit_grants.list",
		);
		expect(domainOpSchema.parse("benefit_grants.get")).toBe(
			"benefit_grants.get",
		);
		// Grants change only through purchases, so Studio has no write for them.
		expect(domainOpSchema.safeParse("benefit_grants.create").success).toBe(
			false,
		);
		// The money half is read-only; the retry is its only write.
		expect(domainOpSchema.safeParse("payment_intents.delete").success).toBe(
			false,
		);
	});
});

describe("retryWebhookDelivery (the phase 3 write)", () => {
	const sdkDelivery = () => ({
		id: DELIVERY_ID,
		object: "webhook_delivery",
		endpoint_id: ENDPOINT_ID,
		event_id: EVENT_ID,
		url: "https://example.com/webhooks",
		payload: { id: EVENT_ID },
		headers: { "senly-signature": "t=1,v1=ab" },
		status_code: 500,
		response_body: "internal server error",
		response_time_ms: 240,
		error: "connect ETIMEDOUT",
		status: "PENDING",
		attempts: 2,
		next_retry_at: 1_757_907_200,
		delivered_at: null,
		trigger: "RETRY",
		created_at: 1_757_815_200,
		updated_at: 1_757_907_200,
	});

	const replayApi = (
		replay: DomainWriteCallable,
	): {
		api: Parameters<typeof retryWebhookDelivery>[0];
		contexts: unknown[];
	} => {
		const contexts: unknown[] = [];
		const refuse = async (): Promise<never> => {
			throw new Error("not under test");
		};
		return {
			api: {
				customers: { create: refuse, update: refuse, delete: refuse },
				webhookDeliveries: {
					replay: async (context) => {
						contexts.push(context);
						return replay(context);
					},
				},
				products: {
					create: refuse,
					update: refuse,
					delete: refuse,
					benefits: { attach: refuse, detach: refuse },
				},
				prices: {
					create: refuse,
					update: refuse,
					archive: refuse,
					tiers: { create: refuse },
				},
				discounts: { create: refuse, update: refuse, delete: refuse },
				invoices: {
					create: refuse,
					update: refuse,
					finalize: refuse,
					void: refuse,
					markUncollectible: refuse,
				},
				invoiceItems: {
					create: refuse,
					retrieve: refuse,
					update: refuse,
					delete: refuse,
				},
				subscriptions: {
					update: refuse,
					cancel: refuse,
					pause: refuse,
					resume: refuse,
				},
				checkout: { sessions: { create: refuse, expire: refuse } },
				meters: { create: refuse, update: refuse, usage: refuse },
				meterEvents: { create: refuse },
				paymentMethods: {
					create: refuse,
					update: refuse,
					attach: refuse,
					detach: refuse,
					delete: refuse,
				},
				benefits: { create: refuse, update: refuse, delete: refuse },
			},
			contexts,
		};
	};

	it("re-queues through the callable and answers the wire-shaped row", async () => {
		const { api, contexts } = replayApi(async () => sdkDelivery());

		const summary = await retryWebhookDelivery(api, DELIVERY_ID);

		// The id is a path parameter in `ctx.params`, never a body field.
		expect(contexts).toEqual([{ params: { id: DELIVERY_ID } }]);
		expect(summary).toEqual({
			id: DELIVERY_ID,
			endpointId: ENDPOINT_ID,
			eventId: EVENT_ID,
			eventType: null,
			url: "https://example.com/webhooks",
			status: "PENDING",
			attempts: 2,
			statusCode: 500,
			responseTimeMs: 240,
			deliveredAt: null,
			nextRetryAt: new Date(1_757_907_200 * 1000).toISOString(),
			trigger: "RETRY",
			createdAt: new Date(1_757_815_200 * 1000).toISOString(),
		});
	});

	it("names a delivery the api says is missing", async () => {
		const notFound = Object.assign(
			new Error(`Webhook delivery ${DELIVERY_ID} not found`),
			{ statusCode: 404 },
		);
		// The endpoint factory wraps every handler failure one link deep.
		const wrapped = Object.assign(new Error(notFound.message), {
			name: "ENDPOINT_ERROR",
			cause: notFound,
		});

		for (const cause of [notFound, wrapped]) {
			const { api } = replayApi(async () => {
				throw cause;
			});
			const failure = await rejection(() =>
				retryWebhookDelivery(api, DELIVERY_ID),
			);
			// The not-found code names this resource; the api's message passes through unchanged.
			expect(failure.code).toBe("unknown_webhook_delivery");
			expect(failure.message).toBe(`Webhook delivery ${DELIVERY_ID} not found`);
			expect(DOMAIN_ERROR_STATUS[failure.code]).toBe(404);
		}
	});

	it("refuses an answer that is not a delivery", async () => {
		const { api } = replayApi(async () => ({ object: "list", data: [] }));

		const failure = await rejection(() =>
			retryWebhookDelivery(api, DELIVERY_ID),
		);

		expect(failure.code).toBe("write_failed");
	});
});
