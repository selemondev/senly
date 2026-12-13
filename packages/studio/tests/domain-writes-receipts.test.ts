import { describe, expect, it, vi } from "vitest";

import type { ReceiptDetail } from "../src/lanes/domain/contract";
import { resolveReceipt, creditReceipt } from "../src/lanes/domain/write";
import type {
	DomainWriteCallable,
	DomainWriteCallables,
} from "../src/lanes/domain/write";
import { rejection } from "./support/rejection";

const RECEIPT_ID = "0199a0a0-0000-7000-8000-000000000081";
const ATTEMPT_ID = "pat_0199a0a0-0000-7000-8000-000000000011";
const APPROVAL_ID = "oap_0199a0a0-0000-7000-8000-000000000099";

const refuse: DomainWriteCallable = async () => {
	throw new Error("not under test here");
};

const callablesResolvingWith = (
	resolve: DomainWriteCallable,
): DomainWriteCallables => ({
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
	paymentReceipts: { credit: refuse, resolve },
});

describe("resolveReceipt", () => {
	it("reports a resolution held for a second operator as operator_approval_pending and loads no detail", async () => {
		const resolve = vi.fn(async () => ({
			object: "operator_approval",
			id: APPROVAL_ID,
			action: "payment_receipt.resolve",
			status: "pending",
			reasons: ["confirm_competing_hints", "high_value"],
		}));
		const detailOf = vi.fn(async (): Promise<ReceiptDetail> => {
			throw new Error("a held resolution must not reload the receipt");
		});
		const api = callablesResolvingWith(resolve);

		const error = await rejection(() =>
			resolveReceipt(
				api,
				RECEIPT_ID,
				{
					actor: "ops-wanjiku",
					action: "apply_to_attempt",
					paymentAttemptId: ATTEMPT_ID,
					note: "Customer confirmed the transfer by email",
					confirmCompetingHints: true,
					idempotencyKey: "resolve-held-1",
				},
				detailOf,
				async () => {
					throw new Error("Unexpected invoice lookup");
				},
			),
		);

		expect(error.code).toBe("operator_approval_pending");
		expect(error.message).toContain(APPROVAL_ID);
		expect(error.message).toContain("it picks one of several hinting attempts");
		expect(error.message).toContain("you approve it yourself after 24 hours");
		expect(error.message).toContain(
			"the amount is at or above the asset's high-value limit",
		);
		expect(detailOf).not.toHaveBeenCalled();
		expect(resolve).toHaveBeenCalledWith({
			params: { id: `rcpt_${RECEIPT_ID}` },
			headers: { "idempotency-key": "resolve-held-1" },
			body: {
				actor: "ops-wanjiku",
				action: "apply_to_attempt",
				note: "Customer confirmed the transfer by email",
				payment_attempt: ATTEMPT_ID,
				confirm_competing_hints: true,
			},
		});
	});

	it("says only another operator can approve a buyer_claim hold and never offers self-approval", async () => {
		const resolve = vi.fn(async () => ({
			object: "operator_approval",
			id: APPROVAL_ID,
			action: "payment_receipt.resolve",
			status: "pending",
			reasons: ["buyer_claim"],
		}));
		const detailOf = vi.fn(async (): Promise<ReceiptDetail> => {
			throw new Error("a held resolution must not reload the receipt");
		});

		const error = await rejection(() =>
			resolveReceipt(
				callablesResolvingWith(resolve),
				RECEIPT_ID,
				{
					actor: "ops-wanjiku",
					action: "apply_to_attempt",
					paymentAttemptId: ATTEMPT_ID,
					note: "Buyer says this transfer is theirs",
					idempotencyKey: "resolve-held-claim",
				},
				detailOf,
				async () => {
					throw new Error("Unexpected invoice lookup");
				},
			),
		);

		expect(error.code).toBe("operator_approval_pending");
		expect(error.message).toContain("a buyer reported this transaction");
		expect(error.message).toContain("Only another operator can approve it.");
		expect(error.message).not.toContain("24 hours");
		expect(detailOf).not.toHaveBeenCalled();
	});
});

describe("Receipt invoice currency", () => {
	it("rejects cross-currency invoices before either credit path calls the SDK", async () => {
		const credit = vi.fn(refuse);
		const resolve = vi.fn(refuse);
		const api = callablesResolvingWith(resolve);
		const writes = {
			...api,
			paymentReceipts: { ...api.paymentReceipts!, credit },
		};
		const payload = {
			customerId: "cus_0199a0a0-0000-7000-8000-000000000011",
			invoiceId: "in_0199a0a0-0000-7000-8000-000000000012",
		};
		const currencies = async () => ({ receipt: "KES", invoice: "USD" });
		const detail = async (): Promise<ReceiptDetail> => {
			throw new Error("Unexpected write");
		};
		for (const operation of [
			() => creditReceipt(writes, RECEIPT_ID, payload, detail, currencies),
			() =>
				resolveReceipt(
					writes,
					RECEIPT_ID,
					{
						...payload,
						actor: "Operator",
						action: "credit_customer",
						note: "Apply receipt",
						idempotencyKey: "receipt-credit",
					},
					detail,
					currencies,
				),
		]) {
			const error = await rejection(operation);
			expect(error.code).toBe("invalid_input");
			expect(error.message).toContain("Choose an invoice in KES");
		}
		expect(credit).not.toHaveBeenCalled();
		expect(resolve).not.toHaveBeenCalled();
	});
});
