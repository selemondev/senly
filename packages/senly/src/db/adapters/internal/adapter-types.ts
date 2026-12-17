import type { TaxBehavior } from "@senly/shared";

import { type LineTaxCalculator } from "@/core/ledger/tax-allocation";
import type {
	CheckoutSessionResponse as PublicCheckoutSessionResponse,
	CustomerCreate as PublicCustomerCreate,
	CustomerResponse as PublicCustomerResponse,
	InvoiceResponse as PublicInvoiceResponse,
	PaymentIntentResponse as PublicPaymentIntentResponse,
	RefundResponse as PublicRefundResponse,
	SubscriptionResponse as PublicSubscriptionResponse,
} from "@/core/schemas";
import type { TestClockOutcomeName } from "@/core/test-clocks/outcomes";
import type { TestClockRef } from "@/core/types/context";
import type { Where } from "@/core/types/db/adapter";
import type {
	DbDiscount,
	DbInvoiceLineItem,
	DbSubscription,
} from "@/core/types/db/schema/db";

export type JsonRecordValue =
	| string
	| number
	| boolean
	| bigint
	| Date
	| null
	| undefined
	| readonly JsonRecordValue[]
	| { readonly [key: string]: JsonRecordValue };

export type UnknownRecord = Record<string, JsonRecordValue>;

export type CustomerCreate = PublicCustomerCreate & {
	test_clock_id?: string;
	time_zone?: string | null;
};

export type CustomerResponse = PublicCustomerResponse & TestClockRef;

export type SubscriptionResponse = PublicSubscriptionResponse & TestClockRef;

export type InvoiceResponse = PublicInvoiceResponse & TestClockRef;

export type PaymentIntentResponse = PublicPaymentIntentResponse & TestClockRef;

export type RefundResponse = PublicRefundResponse & TestClockRef;

export type CheckoutSessionResponse = PublicCheckoutSessionResponse &
	TestClockRef;

export type InvoiceLineTaxSubject = {
	productId: string;
	priceId: string;
	currency: string;
};

export type InvoicePricingLine = {
	amount: number;
	taxRate: number;
	taxBehavior?: `${TaxBehavior}`;
	discountable: boolean;
	lineDiscount?: number;
	fixedTax?: number;
	fixedShift?: number;
	taxSubject?: InvoiceLineTaxSubject;
};

export type InvoiceLineTax = {
	calculator: LineTaxCalculator;
	customerId: string | undefined;
};

export type InvoiceTotals = {
	subtotal: number;
	tax: number;
	discount: number;
	total: number;
	amount_due: number;
};

export type InvoicePricing = {
	lines: Array<{ amount: number; discount_amount: number; tax_amount: number }>;
	subtotal: number;
	discount: number;
	tax: number;
	total: number;
};

export type DiscountFirstApplied = { at: Date; periodStart: boolean };

export type Discount_Response = {
	times_redeemed: number;
	valid: boolean;
} & DbDiscount;

export type InvoiceLineItemFinder = (
	model: "invoice_line_items",
	where?: Where[],
	options?: {
		limit?: number;
		offset?: number;
		sortBy?: { field: string; direction: "asc" | "desc" };
	},
) => Promise<DbInvoiceLineItem[]>;

export type MeterLineWindow = {
	meterId: string;
	subscriptionId: string;
	start: Date;
	end: Date;
};

export type SimulatedResult = {
	outcome: TestClockOutcomeName;
	pushed_at: number;
};

export type DueRenewal = {
	row: DbSubscription;
	id: string;
	at: Date;
	periodEnd: Date;
};
