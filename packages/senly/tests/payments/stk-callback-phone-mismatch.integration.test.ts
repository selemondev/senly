import { setDefaultTimeout } from "bun:test";

import { Currency, PaymentIntentStatus } from "@senly/shared";
import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
	vi,
} from "vitest";

import { processDarajaCallback } from "@/core/providers/daraja/process";
import { handlePaymentCallbackDurable } from "@/core/queue/workers/payments";
import type { PaymentContext } from "@/core/types/context";
import type { PaymentCallbackJobData } from "@/core/types/queues.interface";
import { DEFAULT_VERSION } from "@/core/utils/version";
import { partialFake } from "@/test-support/partial-fake";
import { createTestPaymentRegistry } from "@/test-support/payment-registry";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

const skip = integrationUnavailableReason();

interface StkCallbackMetadataItem {
	Name: string;
	Value: string | number;
}

interface StkCallbackPayload {
	Body: {
		stkCallback: {
			MerchantRequestID: string;
			CheckoutRequestID: string;
			ResultCode: number;
			ResultDesc: string;
			CallbackMetadata?: { Item: StkCallbackMetadataItem[] };
		};
	};
}

const stkBody = (
	phone: number | undefined,
	resultCode = 0,
): StkCallbackPayload => {
	const stkCallback: StkCallbackPayload["Body"]["stkCallback"] = {
		MerchantRequestID: "mr_phone",
		CheckoutRequestID: "ws_CO_phone",
		ResultCode: resultCode,
		ResultDesc:
			resultCode === 0
				? "The service request is processed successfully."
				: "Request cancelled by user",
	};
	if (resultCode === 0) {
		const items: StkCallbackMetadataItem[] = [
			{ Name: "Amount", Value: 10 },
			{ Name: "MpesaReceiptNumber", Value: "QKT1PHONE1" },
			{ Name: "TransactionDate", Value: 20261105120000 },
		];
		if (phone !== undefined) {
			items.push({ Name: "PhoneNumber", Value: phone });
		}
		stkCallback.CallbackMetadata = { Item: items };
	}
	return { Body: { stkCallback } };
};

describe("the phone_mismatch flag on a queued STK callback", () => {
	const queued = async (
		body: ReturnType<typeof stkBody>,
		intentPhone: string,
	) => {
		const add = vi.fn<
			(
				name: string,
				payload: { data: PaymentCallbackJobData },
			) => Promise<{ id: string }>
		>(async () => ({ id: "job_1" }));
		type AttemptRecord = NonNullable<
			Awaited<
				ReturnType<
					PaymentContext["internalAdapter"]["findPaymentAttemptByProviderReference"]
				>
			>
		>;
		const prompt = partialFake<AttemptRecord>({
			id: "pat_1",
			payment_intent_id: "pi_1",
			provider: "DARAJA",
			flow: "PUSH_PROMPT",
			provider_reference: "ws_CO_phone",
			raw: { merchant_request_id: "mr_phone" },
			payer_type: "phone",
			payer_identifier: intentPhone,
			last_error: null,
		});
		await processDarajaCallback(
			partialFake<PaymentContext>({
				internalAdapter: {
					findPaymentAttemptByProviderReference: async () => prompt,
					findPaymentIntentById: async () => ({
						id: "pi_1",
						amount: 1_000,
						status: PaymentIntentStatus.PROCESSING,
					}),
					findLatestPaymentAttempts: async (ids: string[]) =>
						new Map(ids.map((id) => [id, prompt])),
					findPaymentIntentPayer: async () => null,
				},
				internalQueues: { payment: { add, getJob: async () => undefined } },
				options: {},
			}),
			body,
		);
		const firstCall = add.mock.calls[0];
		if (!firstCall) {
			throw new Error("Expected a queued payment callback job");
		}
		return firstCall[1].data.phone_mismatch;
	};

	test.each([
		["+254712345678", 254712345678],
		["0712345678", 254712345678],
		["254712345678", 254712345678],
	])(
		"is false when the intent's phone %s and the paying phone %s are the same number",
		async (intentPhone, reported) => {
			expect(await queued(stkBody(reported), intentPhone)).toBe(false);
		},
	);

	test("is true when another phone paid", async () => {
		expect(await queued(stkBody(254733999000), "+254712345678")).toBe(true);
	});

	test("is false when the callback does not name the paying phone", async () => {
		expect(await queued(stkBody(undefined), "+254712345678")).toBe(false);
	});

	test("is false for a cancelled prompt, which carries no phone", async () => {
		expect(await queued(stkBody(undefined, 1032), "+254712345678")).toBe(false);
	});
});

describe.skipIf(skip !== null)(
	"STK callbacks from another phone (real PostgreSQL)",
	() => {
		setDefaultTimeout(120_000);
		let database: TestDatabase;
		const warnings: string[] = [];
		const context = partialFake<PaymentContext>({
			options: {},
			logger: {
				warn: (message: string) => warnings.push(message),
				info: () => {},
				error: () => {},
			},
			paymentRegistry: createTestPaymentRegistry(),
		});

		beforeAll(async () => {
			database = await createTestDatabase();
			context.internalAdapter = database.internalAdapter;
		}, 120_000);
		afterAll(async () => {
			await database?.teardown();
		});
		beforeEach(async () => {
			warnings.length = 0;
			await database.reset();
		});

		const seedProcessingIntent = async () => {
			const customer = await database.internalAdapter.createCustomer({
				email: `payer-${Date.now()}@example.com`,
				first_name: "Wanjiru",
				phone_number: "+254712345678",
			});
			const intent = await database.internalAdapter.createPaymentIntent({
				amount: 1_000,
				currency: Currency.KES,
				phone_number: "+254712345678",
				customer_id: customer.id,
				provider: "DARAJA",
			});
			await database.internalAdapter.updatePaymentIntentStatusIfCurrent(
				intent.id,
				[PaymentIntentStatus.REQUIRES_CONFIRMATION],
				{ status: PaymentIntentStatus.PROCESSING },
			);
			await database.internalAdapter.createPaymentAttempt({
				payment_intent_id: intent.id,
				provider: "DARAJA",
				network: "mpesa",
				flow: "PUSH_PROMPT",
				status: "STARTED",
				amount: 1_000,
				currency: Currency.KES,
				asset_id: Currency.KES,
				asset_symbol: Currency.KES,
				asset_decimals: 2,
				asset_unit: Currency.KES,
				asset_amount: 1_000n,
				asset_offset: 0n,
				asset_amount_received: 0n,
				provider_reference: "ws_CO_phone",
				payer_type: "phone",
				payer_identifier: "254712345678",
				account: "600000",
				raw: { merchant_request_id: "mr_phone" },
			});
			return intent;
		};

		const callbackFor = (
			intentId: string,
			extra: Partial<PaymentCallbackJobData> & { phone_number?: string },
		): PaymentCallbackJobData => {
			// SAFETY: extra only adds phone_mismatch, result overrides, or the legacy phone_number field.
			return {
				provider: "DARAJA",
				provider_account_id: "600000",
				payment_intent_id: intentId,
				provider_transaction_id: "ws_CO_phone",
				provider_event_id: "EVT_PHONE",
				provider_event_payload_hash: "hash_phone",
				provider_receipt_number: "QKT1PHONE1",
				result_code: 0,
				result_description: "The service request is processed successfully.",
				amount: 1_000,
				...extra,
			} as PaymentCallbackJobData;
		};

		const run = (job: PaymentCallbackJobData) =>
			handlePaymentCallbackDurable(
				job,
				context,
				database.internalAdapter,
				database.adapter,
				DEFAULT_VERSION,
			);

		const ledgerRows = async () =>
			Number(
				(
					await database.pool.query<{ count: string }>(
						"select count(*)::text as count from ledger_entries",
					)
				).rows[0]?.count,
			);

		test("a success from another phone is refused and leaves the payment PROCESSING with nothing posted", async () => {
			const intent = await seedProcessingIntent();

			await run(callbackFor(intent.id, { phone_mismatch: true }));

			const after = await database.internalAdapter.findPaymentIntentById(
				intent.id,
			);
			expect(after?.status).toBe(PaymentIntentStatus.PROCESSING);
			expect(await ledgerRows()).toBe(0);
			expect(warnings).toContain(
				"Refusing to settle STK callback: reported phone number does not match the payment intent",
			);
		});

		test("a success from the prompted phone settles the payment", async () => {
			const intent = await seedProcessingIntent();

			await run(callbackFor(intent.id, { phone_mismatch: false }));

			const after = await database.internalAdapter.findPaymentIntentById(
				intent.id,
			);
			expect(after?.status).toBe(PaymentIntentStatus.SUCCEEDED);
			expect(warnings).not.toContain(
				"Refusing to settle STK callback: reported phone number does not match the payment intent",
			);
		});

		test("a job queued by an earlier release with another phone_number is refused", async () => {
			const intent = await seedProcessingIntent();

			await run(callbackFor(intent.id, { phone_number: "254733999000" }));

			const after = await database.internalAdapter.findPaymentIntentById(
				intent.id,
			);
			expect(after?.status).toBe(PaymentIntentStatus.PROCESSING);
			expect(await ledgerRows()).toBe(0);
		});

		test("a job queued by an earlier release with the prompted phone_number settles", async () => {
			const intent = await seedProcessingIntent();

			await run(callbackFor(intent.id, { phone_number: "0712345678" }));

			const after = await database.internalAdapter.findPaymentIntentById(
				intent.id,
			);
			expect(after?.status).toBe(PaymentIntentStatus.SUCCEEDED);
		});

		test("a cancelled prompt still fails the STK attempt whatever phone_mismatch says", async () => {
			const intent = await seedProcessingIntent();

			await run(
				callbackFor(intent.id, {
					phone_mismatch: true,
					result_code: 1032,
					result_description: "Request cancelled by user",
					amount: undefined,
					provider_receipt_number: undefined,
				}),
			);

			const after = await database.internalAdapter.findPaymentIntentById(
				intent.id,
			);
			expect(after?.status).toBe(PaymentIntentStatus.REQUIRES_CONFIRMATION);
			const attempts =
				await database.internalAdapter.listPaymentAttemptsForIntent(intent.id);
			expect(attempts.map((attempt) => attempt.status)).toEqual(["FAILED"]);
		});
	},
);
