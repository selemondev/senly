import type {
	BenefitGrantRow,
	CreditNoteRow,
	PaymentMethodRow,
	PayoutRow,
} from "../read";
import {
	LIVE_PAYMENT_METHODS,
	toBenefitGrantSummaries,
	toCheckoutSessionRows,
	toCreditNoteListRows,
	toInvoiceListRows,
	toPaymentIntentSummaries,
	toPaymentMethodSummaries,
	toPayoutRows,
	toSubscriptionSummaries,
	toTransactionSummaries,
} from "../read";
import type { RelatedKey } from "./contract";
import {
	eventsOf,
	hydrate,
	ownedBy,
	paymentIntentAttemptSearch,
} from "./read-shared";
import type { RelationDef } from "./read-shared";

export const CUSTOMER_RELATIONS = {
	"customers.subscriptions": {
		model: "subscriptions",
		scope: ownedBy("customer_id"),
		columns: {
			created: "created_at",
			periodEnd: "current_period_end",
			status: "status",
		},
		search: [],
		filters: { status: "status" },
		rows: async (ctx, raw) =>
			toSubscriptionSummaries(
				ctx,
				await hydrate(raw, "sub_", (id) =>
					ctx.internalAdapter.findSubscriptionById(id),
				),
			),
	},
	"customers.invoices": {
		model: "invoices",
		scope: ownedBy("customer_id"),
		columns: {
			created: "created_at",
			number: "number",
			total: "total",
			amountDue: "amount_due",
			dueDate: "due_date",
			status: "status",
		},
		search: ["number"],
		filters: { status: "status" },
		rows: async (ctx, raw) =>
			toInvoiceListRows(
				ctx,
				await hydrate(raw, "in_", (id) =>
					ctx.internalAdapter.findInvoiceById(id),
				),
			),
	},
	"customers.credit-notes": {
		model: "credit_notes",
		scope: ownedBy("customer_id"),
		columns: { created: "created_at", amount: "amount", status: "status" },
		search: ["number", "memo"],
		filters: { status: "status", outcome: "outcome" },
		rows: (ctx, raw) => {
			// SAFETY: `customers.credit-notes` queries `credit_notes`, whose rows conform to `CreditNoteRow`.
			const rows = raw as CreditNoteRow[];
			return toCreditNoteListRows(ctx, rows);
		},
	},
	"customers.payment-intents": {
		model: "payment_intents",
		scope: ownedBy("customer_id"),
		columns: { created: "created_at", amount: "amount", status: "status" },
		search: ["description"],
		searchExtra: paymentIntentAttemptSearch,
		filters: { status: "status" },
		rows: async (ctx, raw) =>
			toPaymentIntentSummaries(
				ctx,
				await hydrate(raw, "pi_", (id) =>
					ctx.internalAdapter.findPaymentIntentById(id),
				),
			),
	},
	"customers.payment-methods": {
		model: "payment_methods",
		scope: async (_ctx, parentId) => [
			{ field: "customer_id", value: parentId },
			...LIVE_PAYMENT_METHODS,
		],
		columns: { created: "created_at", lastUsed: "last_used_at" },
		search: ["payer_identifier"],
		filters: {},
		rows: (ctx, raw) => {
			// SAFETY: `customers.payment-methods` queries `payment_methods`, whose rows conform to `PaymentMethodRow`.
			const rows = raw as PaymentMethodRow[];
			return toPaymentMethodSummaries(ctx, rows);
		},
	},
	"customers.transactions": {
		model: "transactions",
		scope: ownedBy("customer_id"),
		columns: { created: "created_at", amount: "amount", status: "status" },
		search: ["provider_reference", "description"],
		filters: { status: "status", type: "type" },
		rows: async (ctx, raw) =>
			toTransactionSummaries(
				ctx,
				await hydrate(raw, "txn_", (id) =>
					ctx.internalAdapter.findTransactionById(id),
				),
			),
	},
	"customers.payouts": {
		model: "payouts",
		scope: ownedBy("customer_id"),
		columns: { created: "created_at", amount: "amount", status: "status" },
		search: [
			"recipient_identifier",
			"receiver_party_public_name",
			"provider_reference",
		],
		filters: { status: "status" },
		rows: (ctx, raw) => {
			// SAFETY: `customers.payouts` queries `payouts`, whose rows conform to `PayoutRow`.
			const rows = raw as PayoutRow[];
			return toPayoutRows(ctx, rows);
		},
	},
	"customers.events": eventsOf("customer"),
	"customers.benefit-grants": {
		model: "benefit_grants",
		scope: ownedBy("customer_id"),
		columns: {
			created: "created_at",
			grantedAt: "granted_at",
			status: "status",
		},
		search: [],
		filters: { status: "status" },
		rows: (ctx, raw) => {
			// SAFETY: `customers.benefit-grants` queries `benefit_grants`, whose rows conform to `BenefitGrantRow`.
			const rows = raw as BenefitGrantRow[];
			return toBenefitGrantSummaries(ctx, rows);
		},
	},
	"customers.checkout-sessions": {
		model: "checkout_sessions",
		scope: ownedBy("customer_id"),
		columns: {
			created: "created_at",
			expiresAt: "expires_at",
			status: "status",
		},
		search: ["customer_email"],
		filters: { status: "status" },
		rows: async (ctx, raw, now) =>
			toCheckoutSessionRows(
				ctx,
				await hydrate(raw, "cs_", (id) =>
					ctx.internalAdapter.findCheckoutSessionById(id),
				),
				now,
			),
	},
} satisfies {
	[K in Extract<RelatedKey, `customers.${string}`>]: RelationDef<K>;
};
