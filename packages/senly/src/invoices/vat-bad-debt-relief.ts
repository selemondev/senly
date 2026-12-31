import { ApiError } from "@senly/errors";
import {
	AuditAction,
	type AuditActor,
	EventsEnum,
	InvoiceStatus,
} from "@senly/shared";

import { generateEventIdempotencyKey } from "@/core/api/utils/generate-event-idempotency-key";
import { now } from "@/core/context/clock";
import { getAdapterOperations } from "@/core/db/hooks";
import { addPrefix, stripPrefix } from "@/core/db/utils";
import {
	invoiceTotalRelief,
	invoiceUnpaidTaxShare,
} from "@/core/invoices/invoice-vat";
import {
	invoiceOutstandingVat,
	parseVatBasis,
	postVatBadDebtRelief,
} from "@/core/ledger";
import type {
	EventResponse,
	InvoiceResponse,
	VatBadDebtReliefResponse,
} from "@/core/schemas";
import { parsePublishedCurrency } from "@/core/schemas/versions/2026-12-27/api/published-currency";
import type { InternalAdapter } from "@/core/types/context";
import type { DBAdapter } from "@/core/types/db/adapter";
import type { DbVatBadDebtRelief } from "@/core/types/db/schema/db";
import { exactInteger } from "@/core/utils/exact-integer";
import type { Metadata } from "@/core/utils/metadata";

export interface VatBadDebtReliefInput {
	invoiceId: string;
	actor: string;
	note: string;
	idempotencyKey: string;
}

export interface VatBadDebtReliefWriter {
	apiVersion: string;
	requestId?: string | null;
	audit: {
		actor_type: AuditActor;
		ip_address?: string;
		user_agent?: string;
		metadata?: Metadata;
	};
}

export interface RecordedVatBadDebtRelief {
	relief: VatBadDebtReliefResponse;
	invoice: InvoiceResponse;
	event: EventResponse;
}

type VatReliefUnavailableContext =
	| { invoice_id: string; reason: "not_accrual_basis" }
	| { invoice_id: string; invoice_status: string; reason: "not_uncollectible" }
	| { invoice_id: string; existing_relief: number; reason: "already_recorded" }
	| {
			invoice_id: string;
			unpaid_tax: number;
			outstanding_vat: number;
			reason: "no_unpaid_vat";
	  };

export const toVatBadDebtReliefResponse = (
	row: DbVatBadDebtRelief,
): VatBadDebtReliefResponse => ({
	id: addPrefix("vat_bad_debt_reliefs", row.id),
	object: "vat_bad_debt_relief",
	invoice_id: addPrefix("invoices", row.invoice_id),
	currency: parsePublishedCurrency(row.currency),
	amount: exactInteger(row.amount),
	actor: row.actor,
	note: row.note,
	recorded_at: Math.floor(row.recorded_at.getTime() / 1000),
	created_at: Math.floor(row.created_at.getTime() / 1000),
});

const vatReliefNotAvailable = (
	message: string,
	context: VatReliefUnavailableContext,
) => new ApiError(message, "VAT_RELIEF_NOT_AVAILABLE", 400, context);

export const recordVatBadDebtReliefInTransaction = async (
	internalAdapter: InternalAdapter,
	adapter: DBAdapter,
	input: VatBadDebtReliefInput,
	writer: VatBadDebtReliefWriter,
): Promise<RecordedVatBadDebtRelief> => {
	const rawInvoiceId = stripPrefix(input.invoiceId);
	await internalAdapter.lockInvoiceWithOwners(rawInvoiceId);

	const ops = getAdapterOperations(adapter);
	const invoiceRow = await ops.findOne("invoices", [
		{ field: "id", value: rawInvoiceId },
	]);
	if (!invoiceRow) {
		throw new ApiError(
			`No invoice found with id: '${input.invoiceId}'`,
			"INVOICE_NOT_FOUND",
			404,
		);
	}

	const invoicePublicId = addPrefix("invoices", invoiceRow.id);
	const vatBasis = parseVatBasis(invoiceRow.vat_basis);
	if (vatBasis !== "accrual") {
		throw vatReliefNotAvailable(
			`Invoice '${invoicePublicId}' is stamped '${invoiceRow.vat_basis ?? "none"}'; VAT bad-debt relief is only available for accrual-basis invoices.`,
			{ invoice_id: invoicePublicId, reason: "not_accrual_basis" },
		);
	}

	if (invoiceRow.status !== InvoiceStatus.UNCOLLECTIBLE) {
		throw vatReliefNotAvailable(
			`Invoice '${invoicePublicId}' is ${invoiceRow.status}; mark it UNCOLLECTIBLE before recording VAT bad-debt relief.`,
			{
				invoice_id: invoicePublicId,
				invoice_status: invoiceRow.status,
				reason: "not_uncollectible",
			},
		);
	}

	const existingRelief = await invoiceTotalRelief(adapter, invoiceRow.id);
	if (existingRelief > 0) {
		throw vatReliefNotAvailable(
			`VAT bad-debt relief has already been recorded for invoice '${invoicePublicId}'.`,
			{
				invoice_id: invoicePublicId,
				existing_relief: existingRelief,
				reason: "already_recorded",
			},
		);
	}

	const unpaidTax = invoiceUnpaidTaxShare({
		total: exactInteger(invoiceRow.total),
		tax: exactInteger(invoiceRow.tax),
		amount_paid: exactInteger(invoiceRow.amount_paid),
		amount_credited: exactInteger(invoiceRow.amount_credited ?? 0),
		tax_credited: exactInteger(invoiceRow.tax_credited ?? 0),
	});
	const outstandingVat = await invoiceOutstandingVat(adapter, invoiceRow.id);
	const amount = Math.min(unpaidTax, Math.max(0, outstandingVat));
	if (amount <= 0) {
		throw vatReliefNotAvailable(
			`Invoice '${invoicePublicId}' has no unpaid VAT eligible for bad-debt relief.`,
			{
				invoice_id: invoicePublicId,
				unpaid_tax: unpaidTax,
				outstanding_vat: outstandingVat,
				reason: "no_unpaid_vat",
			},
		);
	}

	const recordedAt = now();
	const row = await ops.create("vat_bad_debt_reliefs", {
		invoice_id: invoiceRow.id,
		currency: invoiceRow.currency,
		amount,
		actor: input.actor,
		note: input.note,
		idempotency_key: input.idempotencyKey,
		recorded_at: recordedAt,
		created_at: recordedAt,
	});

	await postVatBadDebtRelief(adapter, {
		invoiceId: invoiceRow.id,
		amount,
		currency: invoiceRow.currency,
		createdAt: recordedAt,
	});

	const relief = toVatBadDebtReliefResponse(row);

	const invoice = await internalAdapter.findInvoiceById(invoiceRow.id);
	if (!invoice) {
		throw new Error(`Invoice ${invoiceRow.id} disappeared mid-transaction.`);
	}

	const event = await internalAdapter.createEvent({
		type: EventsEnum.INVOICE_VAT_RELIEF_RECORDED,
		data: { invoice, vat_bad_debt_relief: relief },
		object_type: "invoice",
		object_id: invoiceRow.id,
		api_version: writer.apiVersion,
		request_id: writer.requestId ?? undefined,
		idempotency_key: generateEventIdempotencyKey(
			EventsEnum.INVOICE_VAT_RELIEF_RECORDED,
			relief.id,
		),
	});

	await internalAdapter.createAuditLog({
		action: AuditAction.CREATE,
		actor_type: writer.audit.actor_type,
		actor_id: input.actor,
		object_type: "vat_bad_debt_relief",
		object_id: row.id,
		changes: { after: relief },
		api_version: writer.apiVersion,
		ip_address: writer.audit.ip_address,
		user_agent: writer.audit.user_agent,
		metadata: writer.audit.metadata,
	});

	return { relief, invoice, event };
};
