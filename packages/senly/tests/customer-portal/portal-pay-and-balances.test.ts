import type { ApiError } from "@senly/errors";
import { Currency, InvoiceStatus } from "@senly/shared";
import { describe, expect, test } from "vitest";

import {
	payPortalInvoice,
	portalSummary,
} from "@/core/customer-portal/actions";
import type {
	PortalRouteContext,
	PortalSession,
} from "@/core/customer-portal/session";
import type { CustomerResponse, InvoiceResponse } from "@/core/schemas";
import { partialFake } from "@/test-support/partial-fake";

const BASE = "https://billing.acme.test/api/billing";

const makeCustomer = (
	id: string,
	balances: Partial<Record<Currency, number>> = { KES: 0 },
): CustomerResponse =>
	partialFake<CustomerResponse>({
		id,
		first_name: "Amina",
		last_name: "Wanjiru",
		email: "amina@example.test",
		phone_number: "+254712345678",
		default_payment_method: null,
		balances,
	});

const makeInvoice = (overrides: Partial<InvoiceResponse>): InvoiceResponse =>
	partialFake<InvoiceResponse>({
		id: "in_01939f2e-8c1d-7a3b-9d4e-012345678901",
		customer_id: "cus_owner",
		number: "INV-0001",
		status: InvoiceStatus.OPEN,
		currency: Currency.KES,
		amount_due: 150_000,
		finalized_at: 1_760_000_000,
		...overrides,
	});

const makePortalContext = (
	invoices: InvoiceResponse[],
	tokens: Map<string, string>,
): PortalRouteContext =>
	partialFake<PortalRouteContext>({
		context: {
			appName: "Acme",
			baseURL: BASE,
			internalAdapter: {
				findInvoiceById: async (id: string) =>
					invoices.find((invoice) => invoice.id === id) ?? null,
				findInvoicePaymentToken: async (id: string) => tokens.get(id) ?? null,
				ensureInvoicePaymentToken: async (id: string) => {
					const existing = tokens.get(id);
					if (existing) return existing;
					const created = `pay_tok_${id}`;
					tokens.set(id, created);
					return created;
				},
				sumPayableInvoices: async () => {
					const amountsDue: Record<string, number> = {};
					for (const invoice of invoices) {
						amountsDue[invoice.currency] =
							(amountsDue[invoice.currency] ?? 0) + invoice.amount_due;
					}
					return { count: invoices.length, amountsDue };
				},
				findPaymentMethodById: async () => null,
			},
		},
	});

const makeSession = (customer: CustomerResponse): PortalSession => ({
	sessionId: "cps_1",
	customer,
	expiresAt: 1_900_000_000,
});

describe("payPortalInvoice", () => {
	test("returns the pay token for the session customer's own open finalized invoice", async () => {
		const own = makeInvoice({
			id: "in_own_open",
			customer_id: "cus_owner",
			currency: Currency.USD,
			amount_due: 2_500,
		});
		const tokens = new Map([[own.id, "pay_own_token_1"]]);
		const ctx = makePortalContext([own], tokens);

		const result = await payPortalInvoice(
			ctx,
			makeSession(makeCustomer("cus_owner")),
			own.id,
		);

		expect(result).toEqual({
			object: "invoice_pay_token",
			token: "pay_own_token_1",
			pay_url: `https://billing.acme.test/pay/pay_own_token_1`,
			invoice_id: own.id,
			invoice_status: InvoiceStatus.OPEN,
			currency: Currency.USD,
			amount_due: 2_500,
		});
	});

	test("refuses another customer's invoice with 404 INVOICE_NOT_FOUND", async () => {
		const other = makeInvoice({
			id: "in_other_customer",
			customer_id: "cus_someone_else",
		});
		const ctx = makePortalContext([other], new Map([[other.id, "pay_other"]]));

		await expect(
			payPortalInvoice(ctx, makeSession(makeCustomer("cus_owner")), other.id),
		).rejects.toMatchObject({
			statusCode: 404,
			errorCode: "INVOICE_NOT_FOUND",
		} satisfies Partial<ApiError>);
	});

	test.each([
		["draft", { status: InvoiceStatus.DRAFT, finalized_at: null }],
		["unfinalized", { status: InvoiceStatus.OPEN, finalized_at: null }],
		["uncollectible", { status: InvoiceStatus.UNCOLLECTIBLE }],
		["paid", { status: InvoiceStatus.PAID, amount_due: 0 }],
		["void", { status: InvoiceStatus.VOID, amount_due: 0 }],
		["zero due", { status: InvoiceStatus.OPEN, amount_due: 0 }],
	])(
		"refuses a %s invoice with 409 INVOICE_NOT_PAYABLE",
		async (_label, patch) => {
			const invoice = makeInvoice({ id: "in_unpayable", ...patch });
			const ctx = makePortalContext([invoice], new Map());

			await expect(
				payPortalInvoice(
					ctx,
					makeSession(makeCustomer("cus_owner")),
					invoice.id,
				),
			).rejects.toMatchObject({
				statusCode: 409,
				errorCode: "INVOICE_NOT_PAYABLE",
			} satisfies Partial<ApiError>);
		},
	);
});

describe("portalSummary balances", () => {
	test("keeps per-currency balances and amounts_due separate without summing across currencies", async () => {
		const kesOpen = makeInvoice({
			id: "in_kes_1",
			currency: Currency.KES,
			amount_due: 150_000,
		});
		const usdOpen = makeInvoice({
			id: "in_usd_1",
			currency: Currency.USD,
			amount_due: 2_500,
		});
		const ctx = makePortalContext([kesOpen, usdOpen], new Map());
		const summary = await portalSummary(
			ctx,
			makeSession(makeCustomer("cus_owner", { KES: 50_000, USD: 1_200 })),
		);

		expect(summary.open_invoice_count).toBe(2);
		expect(summary.amounts_due).toEqual({ KES: 150_000, USD: 2_500 });
		expect(summary.balances).toEqual({ KES: 50_000, USD: 1_200 });
		expect(summary.amount_due).not.toBe(152_500);
		expect(summary.credit_balance).not.toBe(51_200);
	});
});
