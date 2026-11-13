import { ApiError } from "@senly/errors";
import { PaymentIntentStatus, TransactionStatus } from "@senly/shared";
import { describe, expect, test } from "vitest";

import { ingestProviderCallback } from "@/core/payments/provider-callback";
import type {
	NormalizedPaymentCallback,
	PaymentProvider,
} from "@/core/payments/provider-registry";
import {
	ProviderCapability,
	ProviderRegistry,
} from "@/core/payments/provider-registry";
import { createDarajaProvider } from "@/core/payments/providers/daraja-provider";
import { createDarajaClient } from "@/core/providers/daraja/client";
import { DARAJA_PROVIDER_ACCOUNT_ID } from "@/core/providers/daraja/idempotency";
import { handlePaymentStatusPoll } from "@/core/queue/workers/worker";
import type { InternalAdapter, PaymentContext } from "@/core/types/context";
import type { InternalQueues } from "@/core/types/queues.interface";
import { testProviderBase } from "@/test-support/provider-fixtures";

const request = (body: unknown) => ({
	body,
	headers: new Headers(),
	url: "https://merchant.example.com/callback",
	sourceIp: "196.201.214.200",
});

const stkBody = (resultCode: number) => ({
	Body: {
		stkCallback: {
			MerchantRequestID: "29115-34620561-1",
			CheckoutRequestID: "ws_CO_191220191020363925",
			ResultCode: resultCode,
			ResultDesc: "The service request is processed successfully.",
			...(resultCode === 0
				? {
						CallbackMetadata: {
							Item: [
								{ Name: "Amount", Value: 10 },
								{ Name: "MpesaReceiptNumber", Value: "NLJ7RT61SV" },
								{ Name: "PhoneNumber", Value: 254708374149 },
							],
						},
					}
				: {}),
		},
	},
});

describe("Daraja provider hooks", () => {
	const daraja = createDarajaProvider(createDarajaClient());

	test("declares its account ID and display name", () => {
		expect(daraja.accountId).toBe(DARAJA_PROVIDER_ACCOUNT_ID);
		expect(daraja.displayName).toBe("M-PESA");
	});

	test("failureCode reads ResultCode from a status query result", () => {
		const state = (raw: unknown) => ({
			status: TransactionStatus.FAILED,
			providerReference: null,
			amount: null,
			raw,
		});
		expect(daraja.failureCode?.(state({ ResultCode: "1032" }))).toBe(1032);
		expect(daraja.failureCode?.(state({ ResultCode: "SFC_IC0003" }))).toBe(
			"SFC_IC0003",
		);
		expect(daraja.failureCode?.(state({}))).toBeNull();
		expect(daraja.failureCode?.(state(null))).toBeNull();
	});

	test("parseCallback normalizes an STK callback", () => {
		const parsed = daraja.parseCallback?.(request(stkBody(0)));
		expect(parsed).toMatchObject({
			providerTransactionId: "ws_CO_191220191020363925",
			paymentIntentId: null,
			providerReceiptNumber: "NLJ7RT61SV",
			resultCode: 0,
			amount: 1000,
		});
		expect(parsed?.providerEventId).toEqual(expect.any(String));
	});

	test("parseCallback returns null for a body that is not an STK callback", () => {
		expect(daraja.parseCallback?.(request({ TransID: "x" }))).toBeNull();
	});
});

describe("ingestProviderCallback", () => {
	const intent = {
		id: "pi_1",
		provider: "AIRTEL_MONEY",
		status: PaymentIntentStatus.PROCESSING,
	};

	const normalized: NormalizedPaymentCallback = {
		providerTransactionId: "AM123",
		paymentIntentId: null,
		providerEventId: "evt_1",
		providerReceiptNumber: "RCPT1",
		resultCode: 0,
		resultDescription: "Paid",
		amount: 1_050,
		raw: { id: "AM123" },
	};

	const harness = (overrides: Partial<PaymentProvider> = {}) => {
		const added: Array<{ name: string; data: unknown; options: unknown }> = [];
		const queues = {
			payment: {
				add: async (name: string, data: unknown, options: unknown) => {
					added.push({ name, data, options });
					return { id: "job_1" };
				},
			},
		} as unknown as InternalQueues;
		const provider: PaymentProvider = {
			...testProviderBase("AIRTEL_MONEY"),
			id: "AIRTEL_MONEY",
			displayName: "Airtel Money",
			accountId: "airtel-1",
			capabilities: () => [ProviderCapability.INITIATE_PUSH],
			supports: () => true,
			initiate: async () => {},
			verifyCallback: async () => undefined,
			parseCallback: () => normalized,
			...overrides,
		};
		const context = {
			paymentRegistry: new ProviderRegistry().register(provider),
			internalQueues: queues,
			options: {},
			logger: {},
			internalAdapter: {
				findPaymentIntentByProviderTransactionId: async (id: string) =>
					id === "AM123" ? intent : null,
				findPaymentIntentById: async (id: string) =>
					id === "pi_1" ? intent : null,
			} as unknown as InternalAdapter,
		} as unknown as PaymentContext;
		return { context, added };
	};

	test("verifies, parses and queues the callback with the provider account ID", async () => {
		const { context, added } = harness();

		const result = await ingestProviderCallback(
			context,
			"AIRTEL_MONEY",
			request({}),
		);

		expect(result).toEqual({
			matched: true,
			paymentIntentId: "pi_1",
			queuedJobId: "job_1",
		});
		expect(added).toHaveLength(1);
		expect(added[0]!.name).toBe("payment:callback:AIRTEL_MONEY");
		expect(added[0]!.data).toMatchObject({
			type: "callback",
			data: {
				provider: "AIRTEL_MONEY",
				provider_account_id: "airtel-1",
				payment_intent_id: "pi_1",
				provider_transaction_id: "AM123",
				provider_event_id: "evt_1",
				provider_receipt_number: "RCPT1",
				amount: 1_050,
				result_code: 0,
			},
		});
	});

	test("scopes the job dedupe ID to the provider", async () => {
		const { context, added } = harness();
		await ingestProviderCallback(context, "AIRTEL_MONEY", request({}));
		expect(added[0]!.options).toMatchObject({
			deduplication: { id: "AIRTEL_MONEY:evt_1" },
		});
	});

	test("queues nothing when verification fails", async () => {
		const { context, added } = harness({
			verifyCallback: async () => {
				throw new ApiError("Bad signature", "CALLBACK_SIGNATURE_INVALID", 403);
			},
		});

		await expect(
			ingestProviderCallback(context, "AIRTEL_MONEY", request({})),
		).rejects.toMatchObject({ errorCode: "CALLBACK_SIGNATURE_INVALID" });
		expect(added).toEqual([]);
	});

	test("reports a body that is not a payment result", async () => {
		const { context, added } = harness({ parseCallback: () => null });

		expect(
			await ingestProviderCallback(context, "AIRTEL_MONEY", request({})),
		).toEqual({ matched: false, reason: "not_a_payment_result" });
		expect(added).toEqual([]);
	});

	test("reports a callback for a payment that does not exist", async () => {
		const { context, added } = harness({
			parseCallback: () => ({ ...normalized, providerTransactionId: "other" }),
		});

		expect(
			await ingestProviderCallback(context, "AIRTEL_MONEY", request({})),
		).toEqual({ matched: false, reason: "unknown_payment" });
		expect(added).toEqual([]);
	});

	test("does not settle a payment that belongs to another provider", async () => {
		const { context, added } = harness();
		context.internalAdapter.findPaymentIntentByProviderTransactionId =
			(async () => ({
				...intent,
				provider: "DARAJA",
			})) as never;

		expect(
			await ingestProviderCallback(context, "AIRTEL_MONEY", request({})),
		).toEqual({ matched: false, reason: "unknown_payment" });
		expect(added).toEqual([]);
	});

	test("refuses a provider that has no callback hooks", async () => {
		const { context } = harness({
			verifyCallback: undefined,
			parseCallback: undefined,
		});

		await expect(
			ingestProviderCallback(context, "AIRTEL_MONEY", request({})),
		).rejects.toMatchObject({ errorCode: "PAYMENT_CAPABILITY_UNSUPPORTED" });
	});

	test("refuses Daraja because its callbacks use the Daraja routes", async () => {
		const { context, added } = harness();
		context.paymentRegistry.register(
			createDarajaProvider(createDarajaClient()),
		);

		await expect(
			ingestProviderCallback(context, "DARAJA", request({})),
		).rejects.toMatchObject({ errorCode: "PAYMENT_CAPABILITY_UNSUPPORTED" });
		expect(added).toEqual([]);
	});

	test("refuses a provider ID that is not registered", async () => {
		const { context } = harness();

		await expect(
			ingestProviderCallback(context, "PESAPAL", request({})),
		).rejects.toMatchObject({ errorCode: "PAYMENT_PROVIDER_NOT_SUPPORTED" });
	});
});

describe("handlePaymentStatusPoll provider hooks", () => {
	const runPoll = async (provider: PaymentProvider, status: string) => {
		const added: Array<{
			name: string;
			data: { data: Record<string, unknown> };
		}> = [];
		const queues = {
			payment: {
				add: async (name: string, data: never) => {
					added.push({ name, data });
					return { id: "job" };
				},
			},
		} as unknown as InternalQueues;
		const internalAdapter = {
			findStalePaymentIntents: async () => [
				{
					id: "pi_1",
					provider: provider.id,
					status,
					amount: 1_000,
					provider_transaction_id: "TX1",
				},
			],
			markPaymentIntentsStatusChecked: async () => undefined,
		} as unknown as InternalAdapter;
		await handlePaymentStatusPoll(internalAdapter, queues, {
			paymentRegistry: new ProviderRegistry().register(provider),
			staleBefore: new Date(),
			limit: 10,
			onError: (_id, error) => {
				throw error;
			},
		});
		return added.map((job) => job.data.data);
	};

	const failedProvider = (
		overrides: Partial<PaymentProvider>,
	): PaymentProvider => ({
		...testProviderBase("AIRTEL_MONEY"),
		id: "AIRTEL_MONEY",
		displayName: "Airtel Money",
		accountId: "airtel-1",
		capabilities: () => [ProviderCapability.QUERY_STATUS],
		supports: () => true,
		initiate: async () => {},
		queryStatus: async () => ({
			status: TransactionStatus.FAILED,
			providerReference: "TX1",
			amount: null,
			raw: { code: "INSUFFICIENT_FUNDS" },
		}),
		...overrides,
	});

	test("stamps a recovered failure with the provider account ID and failure code", async () => {
		const [job] = await runPoll(
			failedProvider({
				failureCode: ({ raw }) =>
					raw && typeof raw === "object" && "code" in raw
						? String(raw.code)
						: null,
			}),
			PaymentIntentStatus.PROCESSING,
		);

		expect(job).toMatchObject({
			provider: "AIRTEL_MONEY",
			provider_account_id: "airtel-1",
			result_code: "INSUFFICIENT_FUNDS",
		});
	});

	test("uses -1 when the provider gives no failure code", async () => {
		const [job] = await runPoll(
			failedProvider({}),
			PaymentIntentStatus.PROCESSING,
		);

		expect(job).toMatchObject({
			provider_account_id: "airtel-1",
			result_code: -1,
		});
	});
});
