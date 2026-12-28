import { ApiError } from "@senly/errors";
import { DARAJA_CATALOG_NETWORK } from "@senly/provider/catalog";
import {
	comparePhones,
	maskedPhoneMatches,
} from "@senly/provider/daraja/protocol";
import {
	CheckoutSessionMode,
	CollectionMethod,
	Currency,
	PaymentIntentStatus,
} from "@senly/shared";
import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
} from "vitest";

import { stripPrefix } from "@/core/db/utils";
import { isUniqueConstraintViolation } from "@/core/idempotency";
import {
	agentLineItemRequestSchema,
	CheckoutSessionCreateRequestSchema,
	invoiceCreateRequestSchema,
	invoiceItemCreateSchema,
	invoiceItemUpdateSchema,
	invoiceUpdateRequestSchema,
	subscriptionCreateRequestSchema,
	subscriptionItemCreateSchema,
	subscriptionItemUpdateSchema,
	subscriptionSchedulePhaseItemSchema,
	subscriptionUpdateRequestSchema,
} from "@/core/schemas";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

import {
	darajaFixtureEnv,
	testDarajaProvider,
	darajaRegistryFactory,
	TEST_DARAJA_SETTINGS,
} from "../../support/daraja";

const skip = integrationUnavailableReason();
const INT32_MAX = 2_147_483_647;
const SAMPLE_UUID = "00000000-0000-4000-8000-000000000001";

describe("Daraja comparePhones hardening, C2B timestamp units, and schema bounds", () => {
	test.each([
		["************", "254712345678", "unknown"],
		["254*********", "254712345678", "unknown"],
		["2547********", "254712345678", "unknown"],
		["25471*******", "254712345678", "unknown"],
		["2547********", "********5678", "unknown"],
		["254712******", "******345678", "unknown"],
		["25471*******", "25472*******", "mismatch"],
		["2547 ***** 678", "254712345678", "match"],
		["254712***678", "254712345***", "match"],
		["0712***678", "254712345678", "match"],
	] as const)("comparePhones(%s, %s) === %s", (shown, other, expected) => {
		expect(comparePhones(shown, other)).toBe(expected);
		expect(maskedPhoneMatches(shown, other)).toBe(expected === "match");
	});

	test("Daraja C2B confirmation inbound fact computes occurredAt in milliseconds (2026, not 1970)", async () => {
		const adapter = await testDarajaProvider({
			...darajaFixtureEnv(),
			DARAJA_C2B_ENABLED: "true",
		}).connect({
			key: "shop",
			mode: "test",
			baseURL: "https://acme.test/api/billing",
		});
		const c2bEndpoint = adapter.callbacks.find(
			(route) => route.name === "c2bConfirmation",
		);
		if (!c2bEndpoint) throw new Error("Missing confirmation route");
		const body = {
			TransactionType: "Pay Bill",
			TransID: "QKTSTIME01",
			TransTime: "20261105120000",
			TransAmount: "150.00",
			BusinessShortCode: TEST_DARAJA_SETTINGS.collect.businessShortCode,
			BillRefNumber: "INV-2026-001",
			InvoiceNumber: "",
			OrgAccountBalance: "5000.00",
			ThirdPartyTransID: "",
			MSISDN: "254712345678",
			FirstName: "Amina",
			MiddleName: "",
			LastName: "Wanjiru",
		};
		const raw = JSON.stringify(body);
		const result = await c2bEndpoint.dispatch(
			{
				receivedAt: new Date(),

				query: new URLSearchParams(),
				body: new TextEncoder().encode(raw),
				headers: new Headers({ "content-type": "application/json" }),
				sourceIp: "196.201.214.200",
			},
			new AbortController().signal,
		);

		expect(result.kind).toBe("event");
		if (result.kind !== "event") return;
		expect(result.facts).toHaveLength(1);
		const fact = result.facts[0];
		expect(fact?.kind).toBe("transfer");
		if (fact?.kind !== "transfer") return;
		expect(fact.occurredAt.toISOString()).toBe("2026-11-05T09:00:00.000Z");
	});

	test("API request schemas reject out-of-range int32 quantity and excessive days_until_due", () => {
		expect(
			subscriptionCreateRequestSchema.safeParse({
				customer_id: `cus_${SAMPLE_UUID}`,
				items: [{ price_id: `price_${SAMPLE_UUID}`, quantity: INT32_MAX + 1 }],
			}).success,
		).toBe(false);
		expect(
			subscriptionCreateRequestSchema.safeParse({
				customer_id: `cus_${SAMPLE_UUID}`,
				items: [{ price_id: `price_${SAMPLE_UUID}`, quantity: INT32_MAX }],
				collection_method: CollectionMethod.SEND_INVOICE,
				days_until_due: 3650,
			}).success,
		).toBe(true);
		expect(
			subscriptionCreateRequestSchema.safeParse({
				customer_id: `cus_${SAMPLE_UUID}`,
				items: [{ price_id: `price_${SAMPLE_UUID}`, quantity: 1 }],
				collection_method: CollectionMethod.SEND_INVOICE,
				days_until_due: 3651,
			}).success,
		).toBe(false);

		expect(
			subscriptionUpdateRequestSchema.safeParse({ days_until_due: 100_000_000 })
				.success,
		).toBe(false);
		expect(
			subscriptionUpdateRequestSchema.safeParse({ days_until_due: 3650 })
				.success,
		).toBe(true);

		expect(
			subscriptionItemCreateSchema.safeParse({
				subscription_id: `sub_${SAMPLE_UUID}`,
				price_id: `price_${SAMPLE_UUID}`,
				quantity: INT32_MAX + 1,
			}).success,
		).toBe(false);
		expect(
			subscriptionItemUpdateSchema.safeParse({ quantity: INT32_MAX + 1 })
				.success,
		).toBe(false);
		expect(
			subscriptionSchedulePhaseItemSchema.safeParse({
				price_id: `price_${SAMPLE_UUID}`,
				quantity: INT32_MAX + 1,
			}).success,
		).toBe(false);

		expect(
			invoiceCreateRequestSchema.safeParse({
				customer_id: `cus_${SAMPLE_UUID}`,
				currency: Currency.KES,
				collection_method: CollectionMethod.SEND_INVOICE,
				days_until_due: 100_000_000,
			}).success,
		).toBe(false);
		expect(
			invoiceCreateRequestSchema.safeParse({
				customer_id: `cus_${SAMPLE_UUID}`,
				currency: Currency.KES,
				collection_method: CollectionMethod.SEND_INVOICE,
				days_until_due: 3650,
			}).success,
		).toBe(true);
		expect(
			invoiceUpdateRequestSchema.safeParse({ days_until_due: 3651 }).success,
		).toBe(false);

		expect(
			invoiceItemCreateSchema.safeParse({
				invoice_id: `in_${SAMPLE_UUID}`,
				description: "Seats",
				quantity: INT32_MAX + 1,
				unit_amount: 100,
				currency: Currency.KES,
			}).success,
		).toBe(false);
		expect(
			invoiceItemUpdateSchema.safeParse({ quantity: INT32_MAX + 1 }).success,
		).toBe(false);

		expect(
			CheckoutSessionCreateRequestSchema.safeParse({
				mode: CheckoutSessionMode.SUBSCRIPTION,
				currency: Currency.KES,
				customer_email: "bounds@example.com",
				line_items: [{ price_id: `price_${SAMPLE_UUID}`, quantity: 1 }],
				days_until_due: 3651,
			}).success,
		).toBe(false);

		expect(
			agentLineItemRequestSchema.safeParse({
				price_id: `price_${SAMPLE_UUID}`,
				quantity: INT32_MAX + 1,
			}).success,
		).toBe(false);
	});
});

describe.skipIf(skip !== null)(
	"concurrent STK receipt claim uniqueness (real PostgreSQL)",
	() => {
		let kit: TestDatabase;

		beforeAll(async () => {
			kit = await createTestDatabase(undefined, await darajaRegistryFactory());
		}, 120_000);

		afterAll(async () => {
			await kit?.teardown();
		});

		beforeEach(async () => {
			await kit.reset();
		});

		const createSucceededIntent = async (email: string, phone: string) => {
			const customer = await kit.internalAdapter.createCustomer({
				email,
				first_name: "Race",
				phone_number: phone,
			});
			const pi = await kit.internalAdapter.createPaymentIntent({
				amount: 5_000,
				currency: Currency.KES,
				customer_id: customer.id,
				provider: "daraja",
			});
			return (await kit.internalAdapter.updatePaymentIntentStatusIfCurrent(
				pi.id,
				[PaymentIntentStatus.REQUIRES_CONFIRMATION],
				{
					status: PaymentIntentStatus.SUCCEEDED,
					completed_at: new Date(),
				},
			))!;
		};

		const receiptInputFor = (paymentIntentId: string, receiptNo: string) => ({
			provider: "daraja" as const,
			provider_transaction_id: receiptNo,
			payment_reference: receiptNo,
			amount: 5_000,
			currency: Currency.KES,
			provider_transaction_time: "20261105120000",
			occurred_at: Math.floor(Date.now() / 1000),
			account: "174379",
			payer_phone_number: "254712345678",
			normalized_payer_phone_number: "254712345678",
			payer_is_masked: false,
			payment_intent_id: paymentIntentId,
			raw: { provider_receipt_number: receiptNo },
			network: DARAJA_CATALOG_NETWORK.id,
			asset_id: Currency.KES,
			asset_amount: "5000",
		});

		test("concurrent recordPushPromptReceipt for two distinct intents with the same M-Pesa receipt lets strictly one claim it", async () => {
			const pi1 = await createSucceededIntent(
				"stk-race-1@example.com",
				"+254712345678",
			);
			const pi2 = await createSucceededIntent(
				"stk-race-2@example.com",
				"+254712345679",
			);
			const receiptNo = "QKRACECLAIM01";

			const outcomes = await Promise.allSettled([
				kit.internalAdapter.recordPushPromptReceipt(
					receiptInputFor(pi1.id, receiptNo),
				),
				kit.internalAdapter.recordPushPromptReceipt(
					receiptInputFor(pi2.id, receiptNo),
				),
			]);

			const fulfilled = outcomes.filter((o) => o.status === "fulfilled");
			const rejected = outcomes.filter((o) => o.status === "rejected");
			expect(fulfilled).toHaveLength(1);
			expect(rejected).toHaveLength(1);

			const reason = rejected[0]?.reason;
			const isConflict =
				(reason instanceof ApiError &&
					reason.errorCode === "PAYMENT_RECEIPT_ALREADY_CLAIMED") ||
				isUniqueConstraintViolation(reason);
			expect(isConflict).toBe(true);

			const winnerId =
				fulfilled[0]?.status === "fulfilled"
					? fulfilled[0].value.payment_intent_id
					: null;
			const loserId = winnerId === stripPrefix(pi1.id) ? pi2.id : pi1.id;
			const winnerFullId = winnerId === stripPrefix(pi1.id) ? pi1.id : pi2.id;

			await expect(
				kit.internalAdapter.recordPushPromptReceipt(
					receiptInputFor(loserId, receiptNo),
				),
			).rejects.toMatchObject({
				errorCode: "PAYMENT_RECEIPT_ALREADY_CLAIMED",
			});

			const idempotentReplay =
				await kit.internalAdapter.recordPushPromptReceipt(
					receiptInputFor(winnerFullId, receiptNo),
				);
			expect(idempotentReplay.payment_intent_id).toBe(
				stripPrefix(winnerFullId),
			);

			const { rows } = await kit.pool.query<{ payment_intent_id: string }>(
				"select payment_intent_id from payment_receipts where provider_transaction_id = $1",
				[receiptNo],
			);
			expect(rows).toHaveLength(1);
			expect(rows[0]?.payment_intent_id).toBe(stripPrefix(winnerFullId));
		});
	},
);
