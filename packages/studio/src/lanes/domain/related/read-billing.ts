import type {
	BenefitGrantRow,
	CreditNoteRow,
	DomainContext,
	DomainWhere,
	PaymentReceiptRow,
	ProviderCallbackRow,
	RefundRow,
} from "../read";
import {
	readCallbackPayoutIds,
	readFundingIntentIds,
	toBenefitGrantSummaries,
	toCreditNoteListRows,
	toInvoiceListRows,
	toPaymentIntentSummaries,
	toProviderCallbackListRow,
	toReceiptSummaries,
	toRefundSummary,
	toSubscriptionSummaries,
	toTransactionSummaries,
} from "../read";
import type { RelatedKey } from "./contract";
import { rawAdapter } from "./read";
import {
	eventsOf,
	hydrate,
	ownedBy,
	paymentIntentAttemptSearch,
} from "./read-shared";
import type { RawRow, RelationDef } from "./read-shared";

const ID_BATCH = 1000;

type SubscriptionSeatRow = {
	id: string;
	external_seat_id: string;
	assigned_at: Date;
	status: "ASSIGNED" | "REVOKED";
	revoked_at: Date | null;
};

const idsWhere = async (
	ctx: DomainContext,
	model: string,
	where: DomainWhere[],
): Promise<string[]> => {
	const adapter = rawAdapter(ctx);
	const ids: string[] = [];
	let last: string | null = null;
	for (;;) {
		const page: RawRow[] = await adapter.findMany({
			model,
			where:
				last === null
					? where
					: [...where, { field: "id", value: last, operator: "gt" }],
			limit: ID_BATCH,
			offset: 0,
			sortBy: { field: "id", direction: "asc" },
		});
		for (const row of page) ids.push(row.id);
		const tail = page[page.length - 1];
		if (tail === undefined || page.length < ID_BATCH) return ids;
		last = tail.id;
	}
};

const isoSeconds = (date: Date): string =>
	new Date(Math.floor(date.getTime() / 1000) * 1000).toISOString();

const callbackListRows = async (ctx: DomainContext, raw: RawRow[]) => {
	// SAFETY: `callbackListRows` is only used by `provider_callbacks` relations, whose rows conform to `ProviderCallbackRow`.
	const rows = raw as ProviderCallbackRow[];
	const payoutIds = await readCallbackPayoutIds(ctx, rows);
	return rows.map((row) =>
		toProviderCallbackListRow(
			row,
			row.provider_reference === null
				? null
				: (payoutIds.get(row.provider_reference) ?? null),
		),
	);
};

const CALLBACK_COLUMNS = { created: "created_at", outcome: "outcome" } as const;
const CALLBACK_SEARCH = [
	"provider_reference",
	"receipt_number",
	"provider_code",
	"outcome_code",
] as const;

const invoiceRows = async (ctx: DomainContext, raw: RawRow[]) =>
	toInvoiceListRows(
		ctx,
		await hydrate(raw, "in_", (id) => ctx.internalAdapter.findInvoiceById(id)),
	);

const paymentIntentRows = async (ctx: DomainContext, raw: RawRow[]) =>
	toPaymentIntentSummaries(
		ctx,
		await hydrate(raw, "pi_", (id) =>
			ctx.internalAdapter.findPaymentIntentById(id),
		),
	);

const transactionRows = async (ctx: DomainContext, raw: RawRow[]) =>
	toTransactionSummaries(
		ctx,
		await hydrate(raw, "txn_", (id) =>
			ctx.internalAdapter.findTransactionById(id),
		),
	);

const INVOICE_COLUMNS = {
	created: "created_at",
	number: "number",
	total: "total",
	amountDue: "amount_due",
	dueDate: "due_date",
	status: "status",
} as const;

const AMOUNT_COLUMNS = {
	created: "created_at",
	amount: "amount",
	status: "status",
} as const;

export const BILLING_RELATIONS = {
	"invoices.payment-intents": {
		model: "payment_intents",
		scope: ownedBy("invoice_id"),
		columns: AMOUNT_COLUMNS,
		search: ["description"],
		searchExtra: paymentIntentAttemptSearch,
		filters: { status: "status" },
		rows: paymentIntentRows,
	},
	"invoices.transactions": {
		model: "transactions",
		scope: async (ctx, parentId) => {
			const intentIds = await idsWhere(ctx, "payment_intents", [
				{ field: "invoice_id", value: parentId },
			]);
			if (intentIds.length === 0) return null;
			return [{ field: "payment_intent_id", value: intentIds, operator: "in" }];
		},
		columns: AMOUNT_COLUMNS,
		search: ["provider_reference", "description"],
		filters: { status: "status", type: "type" },
		rows: transactionRows,
	},
	"invoices.receipts": {
		model: "payment_receipts",
		scope: ownedBy("matched_invoice_id"),
		columns: { created: "created_at", amount: "amount" },
		search: [
			"provider_transaction_id",
			"payment_reference",
			"payer_first_name",
			"payer_last_name",
			"normalized_payer_phone_number",
		],
		filters: {},
		rows: async (ctx, raw) => {
			// SAFETY: `invoices.receipts` queries `payment_receipts`, whose rows conform to `PaymentReceiptRow`.
			const rows = raw as PaymentReceiptRow[];
			return toReceiptSummaries(
				ctx,
				rows,
				await readFundingIntentIds(ctx, rows),
			);
		},
	},
	"invoices.credit-notes": {
		model: "credit_notes",
		scope: ownedBy("invoice_id"),
		columns: AMOUNT_COLUMNS,
		search: ["number", "memo"],
		filters: { status: "status", outcome: "outcome" },
		rows: (ctx, raw) => {
			// SAFETY: `invoices.credit-notes` queries `credit_notes`, whose rows conform to `CreditNoteRow`.
			const rows = raw as CreditNoteRow[];
			return toCreditNoteListRows(ctx, rows);
		},
	},
	"invoices.events": eventsOf("invoice"),

	"subscriptions.invoices": {
		model: "invoices",
		scope: ownedBy("subscription_id"),
		columns: INVOICE_COLUMNS,
		search: ["number"],
		filters: { status: "status" },
		rows: invoiceRows,
	},
	"subscriptions.payment-intents": {
		model: "payment_intents",
		scope: ownedBy("subscription_id"),
		columns: AMOUNT_COLUMNS,
		search: ["description"],
		searchExtra: paymentIntentAttemptSearch,
		filters: { status: "status" },
		rows: paymentIntentRows,
	},
	"subscriptions.benefit-grants": {
		model: "benefit_grants",
		scope: ownedBy("subscription_id"),
		columns: {
			created: "created_at",
			grantedAt: "granted_at",
			status: "status",
		},
		search: [],
		filters: { status: "status" },
		rows: (ctx, raw) => {
			// SAFETY: `subscriptions.benefit-grants` queries `benefit_grants`, whose rows conform to `BenefitGrantRow`.
			const rows = raw as BenefitGrantRow[];
			return toBenefitGrantSummaries(ctx, rows);
		},
	},
	"subscriptions.seats": {
		model: "subscription_seats",
		scope: async (ctx, parentId) => {
			const itemIds = await idsWhere(ctx, "subscription_items", [
				{ field: "subscription_id", value: parentId },
			]);
			if (itemIds.length === 0) return null;
			return [
				{ field: "subscription_item_id", value: itemIds, operator: "in" },
			];
		},
		columns: { assigned: "assigned_at", status: "status" },
		search: ["external_seat_id"],
		filters: { status: "status" },
		rows: async (_ctx, raw) => {
			// SAFETY: `subscriptions.seats` queries `subscription_seats`, whose rows conform to `SubscriptionSeatRow`.
			const seats = raw as SubscriptionSeatRow[];
			return seats.map((row) => ({
				id: `seat_${row.id}`,
				externalSeatId: row.external_seat_id,
				assignedAt: isoSeconds(row.assigned_at),
				status: row.status,
				revokedAt: row.revoked_at === null ? null : isoSeconds(row.revoked_at),
			}));
		},
	},
	"subscriptions.events": eventsOf("subscription"),

	"payment-intents.callbacks": {
		model: "provider_callbacks",
		scope: ownedBy("payment_intent_id"),
		columns: CALLBACK_COLUMNS,
		search: CALLBACK_SEARCH,
		filters: { outcome: "outcome" },
		rows: callbackListRows,
	},
	"payment-intents.transactions": {
		model: "transactions",
		scope: ownedBy("payment_intent_id"),
		columns: AMOUNT_COLUMNS,
		search: ["provider_reference", "description"],
		filters: { status: "status", type: "type" },
		rows: transactionRows,
	},
	"payment-intents.refunds": {
		model: "refunds",
		scope: ownedBy("payment_intent_id"),
		columns: AMOUNT_COLUMNS,
		search: [],
		filters: {},
		rows: async (ctx, raw) => {
			// SAFETY: `payment-intents.refunds` queries `refunds`, whose rows conform to `RefundRow`.
			const refunds = raw as RefundRow[];
			return refunds.map((row) =>
				toRefundSummary(
					{
						id: `ref_${row.id}`,
						payment_intent_id: `pi_${row.payment_intent_id}`,
						provider: row.provider,
						amount: Number(row.amount),
						currency: row.currency,
						reason: row.reason,
						status: row.status,
						last_error: row.last_error,
						provider_metadata: row.provider_metadata,
						created_at: Math.floor(row.created_at.getTime() / 1000),
					},
					ctx.paymentRegistry,
				),
			);
		},
	},
	"payment-intents.events": eventsOf("payment_intent"),

	"payment-methods.subscriptions": {
		model: "subscriptions",
		scope: ownedBy("payment_method_id"),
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
	"payment-methods.invoices": {
		model: "invoices",
		scope: ownedBy("payment_method_id"),
		columns: INVOICE_COLUMNS,
		search: ["number"],
		filters: { status: "status" },
		rows: invoiceRows,
	},
	"payment-methods.events": eventsOf("payment_method"),

	"payouts.callbacks": {
		model: "provider_callbacks",
		scope: async (ctx, parentId) => {
			const [found] = await ctx.adapter.findMany({
				model: "payouts",
				where: [{ field: "id", value: parentId }],
				limit: 1,
			});
			const reference = found?.originator_conversation_id;
			if (reference === undefined || reference === "") return null;
			return [{ field: "provider_reference", value: reference }];
		},
		columns: CALLBACK_COLUMNS,
		search: CALLBACK_SEARCH,
		filters: { outcome: "outcome" },
		rows: callbackListRows,
	},
	"refunds.callbacks": {
		model: "provider_callbacks",
		scope: ownedBy("refund_id"),
		columns: CALLBACK_COLUMNS,
		search: CALLBACK_SEARCH,
		filters: { outcome: "outcome" },
		rows: callbackListRows,
	},
	"refunds.events": eventsOf("refund"),
	"credit-notes.events": eventsOf("credit_note"),
	"checkout-sessions.events": eventsOf("checkout_session"),

	"callbacks.same-reference": {
		model: "provider_callbacks",
		scope: async (ctx, parentId) => {
			const [found] = await ctx.adapter.findMany({
				model: "provider_callbacks",
				where: [{ field: "id", value: parentId }],
				limit: 1,
			});
			const reference = found?.provider_reference;
			if (reference === undefined || reference === null || reference === "") {
				return null;
			}
			return [
				{ field: "provider_reference", value: reference },
				{ field: "id", value: parentId, operator: "ne" },
			];
		},
		columns: CALLBACK_COLUMNS,
		search: CALLBACK_SEARCH,
		filters: { outcome: "outcome" },
		rows: callbackListRows,
	},
} satisfies {
	[
		K in Extract<
			RelatedKey,
			| `invoices.${string}`
			| `subscriptions.${string}`
			| `payment-intents.${string}`
			| `payment-methods.${string}`
			| `payouts.${string}`
			| `refunds.${string}`
			| `credit-notes.${string}`
			| `checkout-sessions.${string}`
			| `callbacks.${string}`
		>
	]: RelationDef<K>;
};
