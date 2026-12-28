import { Currency, InvoiceStatus, LedgerAccount } from "@senly/shared";
import { describe, expect, test, vi } from "vitest";
import * as z from "zod";

import { creditBalance } from "@/core/customer-balance";
import { applySucceededPaymentToInvoice } from "@/core/invoices/settle-invoice";
import {
	postPaymentCapture,
	postRefundableCapture,
} from "@/core/payments/capture";
import type { PaymentProviderAdapter } from "@/core/payments/contract";
import { ProviderRegistry } from "@/core/payments/provider-registry";
import { resolveReturnedSettlementExcess } from "@/core/payments/refund-ledger";
import type {
	EventResponse,
	InvoiceResponse,
	PaymentIntentResponse,
	RefundResponse,
} from "@/core/schemas";
import { splitCancelCredit } from "@/core/subscriptions/cancel-refund";
import type { InternalAdapter, PaymentContext } from "@/core/types/context";
import type { DBAdapter } from "@/core/types/db/adapter";
import { partialFake } from "@/test-support/partial-fake";

interface RecordedRow {
	model: string;
	account?: string;
	amount?: number;
	currency?: string;
}

const unusedPort = (): never => {
	throw new Error("The test never calls this port");
};

const providerAdapter = (
	id: string,
	asset: {
		id: string;
		symbol: string;
		decimals: number;
		unit: Currency;
		step: bigint;
		min: bigint;
		max: bigint | null;
	},
): PaymentProviderAdapter => ({
	id,
	describe: () => ({
		networks: [
			{
				id: `${id}-net`,
				slug: `${id.toLowerCase()}-net`,
				name: id,
				family: id.toLowerCase(),
				methodType: "mobile_money",
				testnet: false,
				flow: "PUSH_PROMPT",
				payer: { type: "phone", prefixes: ["254"] },
				accounts: [],
				acceptsUnsolicited: false,
				expectedWaitSeconds: { min: 1, max: 60 },
				explorerName: null,
				explorerTxTemplate: null,
				assets: [asset],
			},
		],
		refunds: "none",
		partialRefunds: false,
		timing: {
			checksAfterMs: [],
			checkEveryMs: 1,
			hintChecksAfterMs: [],
			unknownOutcomeFailAfterMs: null,
			silentQueryAfterMs: null,
			promptExpiresAfterMs: null,
			promptWatchAfterMs: null,
			receiptChecksAfterMs: {},
		},
	}),
	collect: {
		normalizePayer: (_networkId: string, value: string) => value,
		prepare: unusedPort,
		send: unusedPort,
		query: unusedPort,
		lookup: unusedPort,
	},
	inbound: {
		routes: {},
		verify: async () => "trusted",
	},
	errors: {
		codes: {
			collect: new Map(),
			refund: new Map(),
			payout: new Map(),
			balance: new Map(),
		},
		fallback: "provider_error",
	},
	check: unusedPort,
});

const createMultiProviderRegistry = () =>
	new ProviderRegistry()
		.register(
			providerAdapter("DARAJA", {
				id: "KES",
				symbol: "KES",
				decimals: 2,
				unit: Currency.KES,
				step: 100n,
				min: 100n,
				max: 25_000_000n,
			}),
		)
		.register(
			providerAdapter("BASE", {
				id: "cKES",
				symbol: "cKES",
				decimals: 6,
				unit: Currency.KES,
				step: 1n,
				min: 10_000n,
				max: null,
			}),
		)
		.register(
			providerAdapter("USDC_BASE", {
				id: "USDC",
				symbol: "USDC",
				decimals: 6,
				unit: Currency.USD,
				step: 1n,
				min: 10_000n,
				max: null,
			}),
		);

const ledgerEntryRowSchema = z.object({
	account: z.string(),
	amount: z.number(),
	currency: z.string(),
});

const recordingLedgerAdapter = (overrides?: {
	findOne?: DBAdapter["findOne"];
	update?: DBAdapter["update"];
}) => {
	const created: RecordedRow[] = [];
	const adapter: DBAdapter = partialFake<DBAdapter>({
		// SAFETY: unit test stub records only ledger_entries fields inspected by assertions.
		create: (async ({ model, data }) => {
			if (model === "ledger_entries") {
				const parsed = ledgerEntryRowSchema.parse(data);
				created.push({ model, ...parsed });
			} else {
				created.push({ model });
			}
			return { id: `${model}_1`, created_at: new Date(0), ...data };
		}) as DBAdapter["create"],
		findOne: overrides?.findOne ?? (async () => null),
		findMany: async () => [],
		update: overrides?.update ?? (async () => null),
		increment: async () => 1050,
		transaction: async (callback) => callback(adapter),
	});
	return { created, adapter };
};

describe("USD step=1 and multi-provider KES provider-scoped step", () => {
	const registry = createMultiProviderRegistry();

	test("refuses to post a capture with no recorded provider", async () => {
		const { adapter, created } = recordingLedgerAdapter();
		const internalAdapter = partialFake<InternalAdapter>({
			findPaymentIntentPayer: async () => ({
				phone_number: null,
				provider: null,
			}),
			findTransactionsByPaymentIntent: async () => [],
			findCheckoutSessionByPaymentIntentId: async () => null,
			lockX402PaymentByIntent: async () => null,
		});
		await expect(
			postPaymentCapture(
				adapter,
				internalAdapter,
				partialFake<PaymentContext>({
					options: {},
					logger: { warn: vi.fn() },
					paymentRegistry: registry,
				}),
				{
					id: "pi_unassigned",
					amount: 1050,
					currency: Currency.USD,
					effective_at: new Date(0),
				},
			),
		).rejects.toMatchObject({ errorCode: "PAYMENT_METHOD_INACTIVE" });
		expect(created).toEqual([]);
	});

	test("USD $10.50 capture posts zero settlement excess", async () => {
		const { adapter, created } = recordingLedgerAdapter();
		const internalAdapter = partialFake<InternalAdapter>({
			findTransactionsByPaymentIntent: async () => [],
			findCheckoutSessionByPaymentIntentId: async () => null,
			lockX402PaymentByIntent: async () => null,
		});
		const context = partialFake<
			Pick<PaymentContext, "options" | "logger" | "paymentRegistry">
		>({
			options: partialFake<PaymentContext["options"]>({}),
			logger: partialFake<PaymentContext["logger"]>({ warn: vi.fn() }),
			paymentRegistry: registry,
		});

		await postPaymentCapture(adapter, internalAdapter, context, {
			id: "pi_usd_1",
			amount: 1050,
			currency: Currency.USD,
			provider: "USDC_BASE",
			effective_at: new Date(0),
		});

		const entries = created.filter((row) => row.model === "ledger_entries");
		expect(entries.map((row) => row.account)).not.toContain(
			LedgerAccount.CREDITS_LIABILITY,
		);
		expect(entries).toContainEqual(
			expect.objectContaining({
				account: LedgerAccount.PROVIDER_CLEARING,
				amount: 1050,
				currency: Currency.USD,
			}),
		);
	});

	test("USD $10.50 refundable capture posts zero settlement excess", async () => {
		const { adapter, created } = recordingLedgerAdapter();

		await postRefundableCapture(adapter, {
			paymentIntentId: "pi_usd_2",
			amount: 1050,
			currency: Currency.USD,
			provider: "USDC_BASE",
			transactionId: "txn_usd_2",
			effectiveAt: new Date(0),
			paymentRegistry: registry,
		});

		const entries = created.filter((row) => row.model === "ledger_entries");
		expect(entries.map((row) => row.account)).not.toContain(
			LedgerAccount.CREDITS_LIABILITY,
		);
		expect(entries).toContainEqual(
			expect.objectContaining({
				account: LedgerAccount.PROVIDER_CLEARING,
				amount: 1050,
				currency: Currency.USD,
			}),
		);
	});

	test("USD $10.50 refund computes zero returned settlement excess", async () => {
		const usdCurrency = Currency.USD;
		const internalAdapter = partialFake<InternalAdapter>({
			findPaymentIntentById: async () =>
				partialFake<PaymentIntentResponse>({
					id: "pi_usd_3",
					amount: 1050,
					currency: usdCurrency,
				}),
			findPaymentIntentPayer: async () => ({
				phone_number: null,
				provider: "USDC_BASE",
			}),
			sumReversedStepUnitsByPaymentIntent: async () => 0,
		});

		const excess = await resolveReturnedSettlementExcess(
			{
				id: "ref_usd_3",
				amount: 1050,
				currency: Currency.USD,
				provider: "USDC_BASE",
				payment_intent_id: "pi_usd_3",
			},
			internalAdapter,
			registry.router().amountRulesForProvider("USDC_BASE", "USD")!.step,
		);

		expect(excess).toBe(0);
	});

	test("USD $10.50 PAYMENT_RECEIPT balance credit posts zero settlement excess", async () => {
		const { adapter, created } = recordingLedgerAdapter({
			// SAFETY: unit test stub returns only the customer and balance rows read by creditBalance.
			findOne: (async ({ model }) => {
				if (model === "customers") {
					return { id: "cus_usd_1", test_clock_id: null };
				}
				if (model === "customer_balances") {
					return { balance: 0 };
				}
				return null;
			}) as DBAdapter["findOne"],
			// SAFETY: unit test stub returns the locked customer row expected by creditBalance.
			update: (async () => ({
				id: "cus_usd_1",
				test_clock_id: null,
			})) as DBAdapter["update"],
		});
		const internalAdapter = partialFake<InternalAdapter>({
			createEvent: async () => partialFake<EventResponse>({ id: "evt_1" }),
		});

		await creditBalance(
			internalAdapter,
			adapter,
			{
				customerId: "cus_usd_1",
				type: "PAYMENT_RECEIPT",
				amount: 1050,
				currency: Currency.USD,
				paymentIntentId: "pi_usd_4",
				paymentReceiptId: "pr_usd_1",
				fundedByProvider: { provider: "USDC_BASE", name: "USDC" },
				effectiveAt: new Date(0),
			},
			{ apiVersion: "2026-11-26" },
		);

		const entries = created.filter((row) => row.model === "ledger_entries");
		expect(entries).toHaveLength(2);
		expect(entries).toContainEqual(
			expect.objectContaining({
				account: LedgerAccount.PROVIDER_CLEARING,
				amount: 1050,
				currency: Currency.USD,
			}),
		);
		expect(entries).toContainEqual(
			expect.objectContaining({
				account: LedgerAccount.CUSTOMER_BALANCE,
				amount: 1050,
				currency: Currency.USD,
			}),
		);
	});

	test("applies a manual payment without assigning a refund provider", async () => {
		const invoice = {
			id: "in_manual",
			currency: Currency.USD,
			subscription_id: null,
			payment_method_id: null,
		};
		const internalAdapter = partialFake<InternalAdapter>({
			lockInvoiceWithOwners: async () => {},
			findInvoiceById: async () => ({
				...invoice,
				status: InvoiceStatus.OPEN,
				amount_due: 1050,
			}),
			findEventByIdempotencyKey: async () => null,
			payInvoiceIfCurrent: async () => ({
				invoice: {
					...invoice,
					status: InvoiceStatus.PAID,
					amount_due: 0,
					amount_paid: 1050,
				},
				unapplied: 0,
			}),
			createEvent: async () => ({ id: "evt_manual" }),
			createAuditLog: async () => ({}),
			findPaymentIntentPayer: async () => ({
				phone_number: null,
				provider: null,
			}),
		});
		const outcome = await applySucceededPaymentToInvoice(
			internalAdapter,
			partialFake<PaymentIntentResponse>({
				id: "pi_manual",
				amount: 1050,
				currency: Currency.USD,
				invoice_id: invoice.id,
				customer_id: "cus_manual",
			}),
			{
				apiVersion: "2026-11-26",
				requestId: "req_manual",
				refundUnapplied: false,
				paymentRegistry: registry,
			},
		);
		expect(outcome).toMatchObject({ kind: "applied", excessRefund: null });
	});

	test("USD $0.50 overpayment on a $10.50 invoice creates a 50-cent excess refund", async () => {
		const usdCurrency = Currency.USD;
		const createRefund = vi.fn(async (input: { amount: number }) =>
			partialFake<RefundResponse>({
				id: "ref_overpay",
				amount: input.amount,
				currency: usdCurrency,
			}),
		);
		const internalAdapter = partialFake<InternalAdapter>({
			lockInvoiceWithOwners: async () => {},
			findInvoiceById: async () =>
				partialFake<InvoiceResponse>({
					id: "in_usd_1",
					status: InvoiceStatus.OPEN,
					amount_due: 1050,
					payment_method_id: null,
					subscription_id: null,
					currency: usdCurrency,
				}),
			findEventByIdempotencyKey: async () => null,
			payInvoiceIfCurrent: async () => ({
				invoice: partialFake<InvoiceResponse>({
					id: "in_usd_1",
					status: InvoiceStatus.PAID,
					amount_due: 0,
					amount_paid: 1050,
					subscription_id: null,
					currency: usdCurrency,
				}),
				unapplied: 50,
			}),
			createEvent: async () => partialFake<EventResponse>({ id: "evt_1" }),
			createAuditLog: async () => partialFake({}),
			findRefundByIdempotencyKey: async () => null,
			findPaymentIntentPayer: async () => ({
				phone_number: null,
				provider: "USDC_BASE",
			}),
			createRefund,
			updateRefundStatusIfCurrent: async () =>
				partialFake<RefundResponse>({
					id: "ref_overpay",
					amount: 50,
					currency: usdCurrency,
				}),
		});

		const outcome = await applySucceededPaymentToInvoice(
			internalAdapter,
			partialFake<PaymentIntentResponse>({
				id: "pi_usd_overpay",
				amount: 1100,
				currency: usdCurrency,
				invoice_id: "in_usd_1",
				customer_id: "cus_usd_1",
			}),
			{
				apiVersion: "2026-11-26",
				requestId: "req_1",
				refundUnapplied: true,
				paymentRegistry: registry,
			},
		);

		expect(outcome?.kind).toBe("applied");
		expect(createRefund).toHaveBeenCalledWith(
			expect.objectContaining({ amount: 50, currency: Currency.USD }),
		);
	});

	test("Daraja KES keeps step=100 for capture, refund excess and cancel split even when cKES step=1 is active", async () => {
		expect(registry.router().amountRules("KES")).toEqual({ step: 1 });
		expect(registry.router().amountRulesForProvider("DARAJA", "KES")).toEqual({
			step: 100,
			min: 100,
			max: 25_000_000,
		});

		const { adapter, created } = recordingLedgerAdapter();
		const internalAdapter = partialFake<InternalAdapter>({
			findTransactionsByPaymentIntent: async () => [],
			findCheckoutSessionByPaymentIntentId: async () => null,
			lockX402PaymentByIntent: async () => null,
			findPaymentIntentById: async () =>
				partialFake<PaymentIntentResponse>({
					id: "pi_kes_legacy",
					amount: 11_658,
					currency: Currency.KES,
				}),
			findPaymentIntentPayer: async () => ({
				phone_number: null,
				provider: "DARAJA",
			}),
			sumReversedStepUnitsByPaymentIntent: async () => 0,
		});
		const context = partialFake<
			Pick<PaymentContext, "options" | "logger" | "paymentRegistry">
		>({
			options: partialFake<PaymentContext["options"]>({}),
			logger: partialFake<PaymentContext["logger"]>({ warn: vi.fn() }),
			paymentRegistry: registry,
		});

		await postPaymentCapture(adapter, internalAdapter, context, {
			id: "pi_kes_legacy",
			amount: 11_658,
			currency: Currency.KES,
			provider: "DARAJA",
			effective_at: new Date(0),
		});

		const captureExcess = created.find(
			(row) =>
				row.model === "ledger_entries" &&
				row.account === LedgerAccount.CREDITS_LIABILITY,
		);
		expect(captureExcess?.amount).toBe(42);
		expect(created).toContainEqual(
			expect.objectContaining({
				model: "ledger_entries",
				account: LedgerAccount.PROVIDER_CLEARING,
				amount: 11_700,
				currency: Currency.KES,
			}),
		);

		const refundExcess = await resolveReturnedSettlementExcess(
			{
				id: "ref_kes_legacy",
				amount: 11_658,
				currency: Currency.KES,
				provider: "DARAJA",
				payment_intent_id: "pi_kes_legacy",
			},
			internalAdapter,
			registry.router().amountRulesForProvider("DARAJA", "KES")!.step,
		);
		expect(refundExcess).toBe(42);

		const split = splitCancelCredit(550, [
			{
				paymentIntentId: "pi_kes_legacy",
				provider: "DARAJA",
				refundable: 1_000,
				intentRemaining: 1_000,
				step: registry.router().amountRulesForProvider("DARAJA", "KES")!.step,
			},
		]);
		expect(split).toEqual({
			refunds: [{ paymentIntentId: "pi_kes_legacy", amount: 500 }],
			refunded: 500,
			toBalance: 50,
		});
	});
});
