import { describe, expect, it, vi } from "vitest";

import type { RefundDetail } from "../src/lanes/domain/contract";
import {
	attachRefundTransaction,
	createRefund,
	processRefund,
} from "../src/lanes/domain/write";
import type {
	DomainWriteCallable,
	DomainWriteCallables,
	RefundDetailOf,
} from "../src/lanes/domain/write";
import { rejection } from "./support/rejection";

const REFUND_ID = "ref_0199a0a0-0000-7000-8000-000000000090";
const INTENT_ID = "pi_0199a0a0-0000-7000-8000-000000000091";
const CUSTOMER_ID = "cus_0199a0a0-0000-7000-8000-000000000092";
const DESTINATION = "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC";

const refuse: DomainWriteCallable = async () => {
	throw new Error("not under test here");
};

const makeDetail = (
	overrides: Partial<RefundDetail["refund"]> = {},
): RefundDetail => ({
	refund: {
		id: REFUND_ID,
		paymentIntentId: INTENT_ID,
		provider: "DARAJA",
		amount: 100_000,
		currency: "KES",
		reason: "REQUESTED_BY_CUSTOMER",
		status: "PENDING",
		sendStatus: "not_sent",
		mode: "provider",
		supportedMode: "provider",
		reference: "ref-001",
		error: null,
		review: null,
		createdAt: "2026-10-30T09:00:00.000Z",
		customerId: CUSTOMER_ID,
		customerName: "Amina Achieng",
		transactionId: null,
		fromBalance: false,
		description: null,
		providerReference: null,
		testClockId: null,
		idempotencyKey: null,
		metadata: null,
		providerMetadata: null,
		succeededAt: null,
		failedAt: null,
		canceledAt: null,
		updatedAt: "2026-10-30T09:01:00.000Z",
		transferStatus: null,
		destination: null,
		network: null,
		destinationOverride: false,
		sourceOverride: false,
		sentFrom: null,
		providerReceipt: null,
		reviewRequiredAt: null,
		reviewReason: null,
		screeningResult: null,
		screenedAt: null,
		transferFailsAt: null,
		errorField: null,
		approvalId: null,
		...overrides,
	},
	events: [],
	callbacks: [],
});

const refundApi = () => {
	const create = vi.fn(async () => ({ id: REFUND_ID }));
	const process = vi.fn(async () => ({ id: REFUND_ID }));
	const cancel = vi.fn(async () => ({ id: REFUND_ID }));
	const recordExternal = vi.fn(async () => ({ id: REFUND_ID }));

	const api: DomainWriteCallables = {
		customers: { create: refuse, update: refuse, delete: refuse },
		webhookDeliveries: { replay: refuse },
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
		refunds: { create, process, cancel },
		paymentIntents: { externalReversals: { create: recordExternal } },
	};

	return { api, create, process, cancel, recordExternal };
};

const providerTarget = async () => ({
	mode: "provider" as const,
	partialRefunds: true,
	externalReversal: true,
	network: "mpesa",
	networkName: "M-PESA",
	step: 100,
	refundable: 150000,
	payer: null,
});
const recordedTarget = async () => ({
	...(await providerTarget()),
	mode: "recorded" as const,
	partialRefunds: false,
	externalReversal: false,
	network: "base",
	networkName: "Base",
	step: 1,
	refundable: 775,
});

describe("refund domain writes", () => {
	it("applies the registered refund step to explicit and implicit full refunds", async () => {
		const { api, create } = refundApi();
		const target = {
			...(await providerTarget()),
			strictStep: true as const,
			refundable: 105,
		};
		for (const amount of [undefined, target.refundable]) {
			const error = await rejection(() =>
				createRefund(
					api,
					{ paymentIntentId: INTENT_ID, mode: "provider", amount },
					async () => makeDetail(),
					async () => target,
				),
			);
			expect(error.code).toBe("invalid_input");
		}
		expect(create).not.toHaveBeenCalled();
	});

	it("creates a provider refund, a chain refund and an external reversal through their own calls", async () => {
		const { api, create, recordExternal } = refundApi();
		const detailOf: RefundDetailOf = async () => makeDetail();

		await createRefund(
			api,
			{
				paymentIntentId: INTENT_ID,
				mode: "provider",
				amount: 150_000,
				reference: "prov-1",
			},
			detailOf,
			providerTarget,
		);
		expect(create).toHaveBeenLastCalledWith({
			body: {
				payment_intent_id: INTENT_ID,
				amount: 150_000,
				metadata: { reference: "prov-1" },
			},
		});

		await createRefund(
			api,
			{
				paymentIntentId: INTENT_ID,
				mode: "recorded",
				reason: "REQUESTED_BY_CUSTOMER",
				actor: "ops-wanjiku",
				destination: DESTINATION,
				destinationOverride: true,
			},
			detailOf,
			recordedTarget,
		);
		expect(create).toHaveBeenLastCalledWith({
			body: {
				payment_intent_id: INTENT_ID,
				reason: "REQUESTED_BY_CUSTOMER",
				actor: "ops-wanjiku",
				destination: DESTINATION,
				destination_override: true,
			},
		});

		await createRefund(
			api,
			{
				paymentIntentId: INTENT_ID,
				mode: "external_reversal",
				amount: 50_000,
				providerReference: "EXT-REF-9",
				actor: "ops-wanjiku",
			},
			detailOf,
			providerTarget,
		);
		expect(recordExternal).toHaveBeenCalledWith({
			params: { id: INTENT_ID },
			body: {
				actor: "ops-wanjiku",
				amount: 50_000,
				provider_reference: "EXT-REF-9",
			},
		});
	});

	it("refuses a chain refund without a destination or a reason and calls nothing", async () => {
		const { api, create } = refundApi();
		for (const missing of [
			{ reason: "OTHER" as const },
			{ destination: DESTINATION },
		]) {
			const error = await rejection(() =>
				createRefund(
					api,
					{
						paymentIntentId: INTENT_ID,
						mode: "recorded",
						actor: "ops-wanjiku",
						...missing,
					},
					async () => makeDetail(),
					recordedTarget,
				),
			);
			expect(error.code).toBe("invalid_input");
		}
		expect(create).not.toHaveBeenCalled();
	});

	it("refuses an external reversal without an operator and calls nothing", async () => {
		const { api, recordExternal } = refundApi();
		const error = await rejection(() =>
			createRefund(
				api,
				{
					paymentIntentId: INTENT_ID,
					mode: "external_reversal",
					providerReference: "EXT-REF-9",
				},
				async () => makeDetail(),
				providerTarget,
			),
		);
		expect(error.code).toBe("invalid_input");
		expect(recordExternal).not.toHaveBeenCalled();
	});

	it("reports an external reversal stored for a second operator as operator_approval_pending", async () => {
		const { api } = refundApi();
		api.paymentIntents = {
			externalReversals: {
				create: vi.fn(async () => ({
					object: "operator_approval",
					id: "oap_01937a00000070008000000000000001",
				})),
			},
		};
		const error = await rejection(() =>
			createRefund(
				api,
				{
					paymentIntentId: INTENT_ID,
					mode: "external_reversal",
					providerReference: "EXT-REF-9",
					actor: "ops-wanjiku",
				},
				async () => makeDetail(),
				providerTarget,
			),
		);
		expect(error.code).toBe("operator_approval_pending");
	});

	it("refuses starting a duplicate provider refund when the reference is outcome_unknown", async () => {
		const { api, create } = refundApi();
		const detailOf: RefundDetailOf = async () => makeDetail();
		const lookup = vi.fn(
			async (ref: string, intentId: string) =>
				ref === "dup-ref-42" && intentId === INTENT_ID,
		);

		const error = await rejection(() =>
			createRefund(
				api,
				{
					paymentIntentId: INTENT_ID,
					mode: "provider",
					reference: "dup-ref-42",
				},
				detailOf,
				providerTarget,
				lookup,
			),
		);
		expect(error.code).toBe("refund_duplicate_reference");
		expect(lookup).toHaveBeenCalledWith("dup-ref-42", INTENT_ID);
		expect(create).not.toHaveBeenCalled();
	});

	it("fails closed when checking an existing unknown-outcome reference fails", async () => {
		const { api, create } = refundApi();
		const detailOf: RefundDetailOf = async () => makeDetail();

		await expect(
			createRefund(
				api,
				{
					paymentIntentId: INTENT_ID,
					mode: "provider",
					reference: "dup-ref-42",
				},
				detailOf,
				providerTarget,
				async () => {
					throw new Error("db unreachable");
				},
			),
		).rejects.toThrow("db unreachable");
		expect(create).not.toHaveBeenCalled();
	});

	it("rejects stale modes, missing modes, partial transfers and unsupported reversals before calling Core", async () => {
		const { api, create, recordExternal } = refundApi();
		const detail = async () => makeDetail();
		const input = {
			paymentIntentId: INTENT_ID,
			actor: "ops-wanjiku",
			reason: "OTHER",
			destination: DESTINATION,
		};
		for (const request of [
			input,
			{ ...input, mode: "provider" },
			{ ...input, mode: "recorded", amount: 100 },
			{ ...input, mode: "external_reversal", providerReference: "ext" },
		]) {
			const error = await rejection(() =>
				createRefund(api, request, detail, recordedTarget),
			);
			expect(error.code).toBe("invalid_input");
		}
		expect(create).not.toHaveBeenCalled();
		expect(recordExternal).not.toHaveBeenCalled();
	});

	it("refuses to create or resend when the provider is no longer configured", async () => {
		const { api, create, process } = refundApi();
		const detail = async () => makeDetail({ supportedMode: null });
		await expect(
			createRefund(
				api,
				{ paymentIntentId: INTENT_ID, mode: "provider" },
				detail,
				async () => null,
			),
		).rejects.toThrow();
		await expect(processRefund(api, REFUND_ID, detail)).rejects.toThrow();
		expect(create).not.toHaveBeenCalled();
		expect(process).not.toHaveBeenCalled();
	});

	it("starts a provider refund through the process call and refuses one stored as outcome_unknown", async () => {
		const { api, process } = refundApi();
		await processRefund(api, REFUND_ID, async () => makeDetail());
		expect(process).toHaveBeenCalledWith({
			params: { id: REFUND_ID },
			body: {},
		});

		const unknown = makeDetail({
			status: "FAILED",
			sendStatus: "outcome_unknown",
		});
		const error = await rejection(() =>
			processRefund(api, REFUND_ID, async () => unknown),
		);
		expect(error.code).toBe("refund_outcome_unknown");
		expect(process).toHaveBeenCalledTimes(1);
	});

	it("never starts a provider refund via the transfer endpoint", async () => {
		const { api, process } = refundApi();
		for (const row of [
			makeDetail({ network: "mpesa" }),
			makeDetail({
				network: "base",
				mode: "recorded",
				transferStatus: "checking",
				status: "PROCESSING",
			}),
		]) {
			await expect(
				attachRefundTransaction(
					api,
					REFUND_ID,
					{ reference: "0x9f2c" },
					async () => row,
				),
			).rejects.toThrow();
		}
		expect(process).not.toHaveBeenCalled();
	});

	it("refuses attaching a transfer while awaiting_approval and attaches it through process once awaiting_transfer", async () => {
		const { api, process } = refundApi();
		const awaiting = makeDetail({
			mode: "recorded",
			network: "base",
			transferStatus: "awaiting_approval",
		});

		const error = await rejection(() =>
			attachRefundTransaction(
				api,
				REFUND_ID,
				{ reference: "0x9f2c" },
				async () => awaiting,
			),
		);
		expect(error.code).toBe("refund_awaiting_approval");
		expect(process).not.toHaveBeenCalled();

		const ready = makeDetail({
			mode: "recorded",
			network: "base",
			supportedMode: "recorded",
			transferStatus: "awaiting_transfer",
		});
		await attachRefundTransaction(
			api,
			REFUND_ID,
			{ reference: "0x9f2c", sourceOverride: true },
			async () => ready,
		);
		expect(process).toHaveBeenCalledWith({
			params: { id: REFUND_ID },
			body: {
				external_transfer: { network: "base", reference: "0x9f2c" },
				source_override: true,
			},
		});
	});
});
