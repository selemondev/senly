import { ApiError, InvalidCursorError } from "@senly/errors";
import {
	EventsEnum,
	InvoiceStatus,
	PaymentIntentStatus,
	Transaction,
	TransactionStatus,
	money,
} from "@senly/shared";
import * as z from "zod";

import { generateEventIdempotencyKey } from "@/core/api/utils/generate-event-idempotency-key";
import { runWithTransaction } from "@/core/context";
import { realClock } from "@/core/context/clock";
import {
	applyBalanceToInvoice,
	type CustomerBalanceApplication,
	creditBalance,
	isBalanceFundingIntent,
	lockCustomer,
	lockInvoiceForBalance,
} from "@/core/customer-balance";
import { getAdapterOperations } from "@/core/db/hooks";
import { addPrefix, stripPrefix, toUnix } from "@/core/db/utils";
import {
	receiptPaidAsset,
	settleUnsolicitedAttempt,
} from "@/core/payments/attempts/attempt-rounds";
import { ledgerNetwork } from "@/core/payments/ledger-network";
import { providerAmountStep } from "@/core/payments/money-scale";
import { payerDisplayOf } from "@/core/payments/payer-identifier";
import {
	type PaymentLineOptions,
	paymentLineForReceipt,
	paymentLineOptionsFor,
} from "@/core/payments/payment-line";
import { isUnverifiedPaymentReceipt } from "@/core/payments/payment-receipt-state";
import { recordReceiptAllocation } from "@/core/payments/receipt-allocations";
import { receiptPayerPhoneDisplay } from "@/core/payments/receipt-payer-phone";
import {
	extractReceiptResolution,
	extractReceiptScreening,
} from "@/core/payments/receipt-review";
import {
	assertNoOutstandingRelocatedTransfer,
	lockReceiptWithTransactionSiblings,
} from "@/core/payments/relocated-transfer";
import { storedPhone } from "@/core/payments/stored-phone";
import type {
	EventResponse,
	PaymentIntentResponse,
	PaymentReceiptListRequest,
	PaymentReceiptResponse,
	PaymentReceiptStatus,
	TransactionResponse,
} from "@/core/schemas";
import type {
	InternalAdapter,
	PaymentContext,
	PaymentReceiptRecord,
} from "@/core/types/context";
import type { DBAdapter, Where } from "@/core/types/db/adapter";
import type { DbPaymentReceipt } from "@/core/types/db/schema/db";
import type { Metadata } from "@/core/utils/metadata";

type BalanceWriter = {
	apiVersion: string;
	requestId?: string | null;
	paymentRegistry?: PaymentContext["paymentRegistry"];
};

type ReceiptFields = Pick<
	PaymentReceiptRecord,
	| "id"
	| "amount"
	| "provider"
	| "network"
	| "provider_transaction_id"
	| "payment_reference"
	| "payer_first_name"
	| "payer_middle_name"
	| "payer_last_name"
	| "payer_phone_number"
	| "normalized_payer_phone_number"
	| "payer_is_masked"
	| "payer_type"
	| "payer_identifier"
	| "matched_invoice_id"
	| "payment_intent_id"
> & {
	status?: PaymentReceiptRecord["status"];
	currency?: string;
	asset_id?: string;
	asset_amount?: string;
	review_reason?: string | null;
	raw: unknown;
	created_at: number | Date;
	occurred_at?: number | Date;
	settled_at?: number | Date | null;
};

// SAFETY: a payment_receipts row holds every ReceiptFields column; the model map types rows as DbPaymentReceipt.
const asReceiptFields = (
	row: ReceiptFields | DbPaymentReceipt,
): ReceiptFields => row as ReceiptFields;

type ReceiptLinks = {
	fundsBalance: boolean;
	customerId: string | null;
};

const SETTLEABLE_STATUSES: ReadonlyArray<string> = [
	InvoiceStatus.OPEN,
	InvoiceStatus.UNCOLLECTIBLE,
];

const RECEIPT_SCAN_BATCH = 100;

export const BALANCE_FUNDING_SUCCEEDABLE_STATUSES = [
	PaymentIntentStatus.REQUIRES_CONFIRMATION,
];

export const paymentReceiptStatus = (
	receipt: Pick<
		ReceiptFields,
		"matched_invoice_id" | "payment_intent_id" | "raw" | "status"
	>,
	links: Pick<ReceiptLinks, "fundsBalance">,
): PaymentReceiptStatus => {
	if (receipt.payment_intent_id && links.fundsBalance) return "credited";
	if (receipt.matched_invoice_id || receipt.payment_intent_id) return "matched";
	if (isUnverifiedPaymentReceipt(receipt)) return "unverified";
	if (receipt.status === "HELD") return "held";
	if (receipt.status === "IGNORED") return "ignored";
	if (receipt.status === "DROPPED") return "dropped";
	if (receipt.status === "NEEDS_REVIEW") return "needs_review";
	return "unmatched";
};

const payerName = (receipt: ReceiptFields): string | null => {
	const name = [
		receipt.payer_first_name,
		receipt.payer_middle_name,
		receipt.payer_last_name,
	]
		.flatMap((part) => {
			const trimmed = part?.trim() ?? "";
			return trimmed === "" ? [] : [trimmed];
		})
		.join(" ");
	return name === "" ? null : name;
};

const toUnixSeconds = (
	value: number | Date | null | undefined,
): number | null => {
	if (value === null || value === undefined) return null;
	return value instanceof Date ? toUnix(value) : value;
};

export const toPaymentReceiptResponse = (
	receipt: ReceiptFields,
	links: ReceiptLinks,
	lineOptions?: PaymentLineOptions,
): PaymentReceiptResponse => {
	const displayPhone =
		receipt.payer_type === "address" ||
		(receipt.payer_phone_number === "" &&
			receipt.normalized_payer_phone_number === null)
			? ""
			: receiptPayerPhoneDisplay(receipt);
	const payer =
		payerDisplayOf(receipt) ??
		(displayPhone ? { type: "phone" as const, display: displayPhone } : null);
	const createdAt = toUnixSeconds(receipt.created_at) ?? 0;
	const occurredAt = toUnixSeconds(receipt.occurred_at) ?? createdAt;
	const settledAt = toUnixSeconds(receipt.settled_at);
	const screening = extractReceiptScreening({
		review_reason: receipt.review_reason ?? null,
		raw: receipt.raw,
	});
	const resolution = extractReceiptResolution(receipt);
	const response: PaymentReceiptResponse = {
		id: addPrefix("payment_receipts", receipt.id),
		object: "payment_receipt",
		amount: receipt.amount,
		receipt_number: receipt.provider_transaction_id,
		account_reference: receipt.payment_reference,
		payer_name: payerName(receipt),
		payer,
		payer_phone_number: displayPhone,
		payment_line: paymentLineForReceipt(receipt, lineOptions),
		status: paymentReceiptStatus(receipt, links),
		invoice_id: receipt.matched_invoice_id
			? addPrefix("invoices", receipt.matched_invoice_id)
			: null,
		customer_id: links.customerId
			? addPrefix("customers", links.customerId)
			: null,
		payment_intent_id: receipt.payment_intent_id
			? addPrefix("payment_intents", receipt.payment_intent_id)
			: null,
		occurred_at: occurredAt,
		recorded_at: createdAt,
		settled_at: settledAt,
		created_at: createdAt,
	};
	if (receipt.status !== undefined) {
		response.lifecycle_status = receipt.status;
	}
	if (receipt.currency !== undefined) {
		response.currency = receipt.currency;
	}
	if (receipt.network !== undefined) {
		response.network = receipt.network;
	}
	if (receipt.asset_id !== undefined) {
		response.asset_id = receipt.asset_id;
	}
	if (receipt.asset_amount !== undefined) {
		response.asset_amount = String(receipt.asset_amount);
	}
	if (receipt.payer_identifier !== undefined) {
		response.payer_identifier = receipt.payer_identifier;
	}
	if (receipt.review_reason !== undefined) {
		response.review_reason = receipt.review_reason;
	}
	if (screening !== null) {
		response.screening = screening;
	}
	if (resolution !== null) {
		response.resolution = resolution;
	}
	return response;
};

const resolveReceiptLinks = async (
	adapter: DBAdapter,
	receipts: ReadonlyArray<ReceiptFields>,
): Promise<Map<string, ReceiptLinks>> => {
	const { findAll } = getAdapterOperations(adapter);
	const intentIds = [
		...new Set(
			receipts.flatMap((receipt) =>
				receipt.payment_intent_id
					? [stripPrefix(receipt.payment_intent_id)]
					: [],
			),
		),
	];
	const invoiceIds = [
		...new Set(
			receipts.flatMap((receipt) =>
				!receipt.payment_intent_id && receipt.matched_invoice_id
					? [stripPrefix(receipt.matched_invoice_id)]
					: [],
			),
		),
	];
	const [intents, invoices] = await Promise.all([
		intentIds.length > 0
			? findAll("payment_intents", [
					{ field: "id", value: intentIds, operator: "in" },
				])
			: [],
		invoiceIds.length > 0
			? findAll("invoices", [
					{ field: "id", value: invoiceIds, operator: "in" },
				])
			: [],
	]);
	const intentById = new Map(intents.map((intent) => [intent.id, intent]));
	const invoiceById = new Map(invoices.map((invoice) => [invoice.id, invoice]));

	return new Map(
		receipts.map((receipt) => {
			const intent = receipt.payment_intent_id
				? intentById.get(stripPrefix(receipt.payment_intent_id))
				: undefined;
			const invoice = receipt.matched_invoice_id
				? invoiceById.get(stripPrefix(receipt.matched_invoice_id))
				: undefined;
			// SAFETY: payment_intents.metadata is stored as a JSON object or null.
			const intentMetadata = (intent?.metadata ?? null) as Metadata | null;
			return [
				receipt.id,
				{
					fundsBalance: intent
						? isBalanceFundingIntent({
								metadata: intentMetadata,
							})
						: false,
					customerId: intent?.customer_id ?? invoice?.customer_id ?? null,
				},
			];
		}),
	);
};

export const describePaymentReceipt = async (
	adapter: DBAdapter,
	receipt: ReceiptFields | DbPaymentReceipt,
	lineOptions?: PaymentLineOptions,
): Promise<PaymentReceiptResponse> => {
	const fields = asReceiptFields(receipt);
	const links = await resolveReceiptLinks(adapter, [fields]);
	return toPaymentReceiptResponse(
		fields,
		links.get(fields.id) ?? { fundsBalance: false, customerId: null },
		lineOptions,
	);
};

export const findPaymentReceipt = async (
	adapter: DBAdapter,
	receiptId: string,
	lineOptions?: PaymentLineOptions,
): Promise<PaymentReceiptResponse | null> => {
	const row = await getAdapterOperations(adapter).findOne("payment_receipts", [
		{ field: "id", value: receiptId },
	]);
	return row
		? describePaymentReceipt(adapter, asReceiptFields(row), lineOptions)
		: null;
};

const receiptStatusFilters = (
	status: PaymentReceiptStatus | undefined,
): Where[] => {
	switch (status) {
		case "unmatched":
		case "unverified":
			return [
				{ field: "matched_invoice_id", value: null },
				{ field: "payment_intent_id", value: null },
			];
		case "held":
			return [{ field: "status", value: "HELD" }];
		case "needs_review":
			return [{ field: "status", value: "NEEDS_REVIEW" }];
		case "ignored":
			return [{ field: "status", value: "IGNORED" }];
		case "dropped":
			return [{ field: "status", value: "DROPPED" }];
		case "credited":
			return [{ field: "payment_intent_id", value: null, operator: "ne" }];
		case "matched":
			return [
				{
					field: "matched_invoice_id",
					value: null,
					operator: "ne",
					connector: "OR",
				},
				{
					field: "payment_intent_id",
					value: null,
					operator: "ne",
					connector: "OR",
				},
			];
		default:
			return [];
	}
};

const createdFilters = (query: PaymentReceiptListRequest): Where[] =>
	(
		[
			["created_gt", "gt"],
			["created_gte", "gte"],
			["created_lt", "lt"],
			["created_lte", "lte"],
		] as const
	).flatMap(([key, operator]) => {
		const value = query[key];
		return value === undefined
			? []
			: [{ field: "created_at", value: new Date(value * 1000), operator }];
	});

export const listPaymentReceipts = async (
	adapter: DBAdapter,
	query: PaymentReceiptListRequest,
	lineOptions?: PaymentLineOptions,
): Promise<{
	object: "list";
	data: PaymentReceiptResponse[];
	has_more: boolean;
}> => {
	const { findMany, findOne } = getAdapterOperations(adapter);
	if (
		query.customer &&
		(query.status === "unmatched" || query.status === "unverified")
	) {
		return { object: "list", data: [], has_more: false };
	}
	const filters: Where[] = [
		...receiptStatusFilters(query.status),
		...(query.review_reason
			? [{ field: "review_reason", value: query.review_reason }]
			: []),
		...createdFilters(query),
		...(query.customer
			? [
					{
						field: "payment_intent_id",
						operator: "in" as const,
						value: {
							model: "payment_intents" as const,
							field: "id",
							where: [{ field: "customer_id", value: query.customer }],
						},
					},
				]
			: []),
	];

	const cursorParam = query.ending_before ? "ending_before" : "starting_after";
	const cursorId = query.ending_before ?? query.starting_after;
	const backward = Boolean(query.ending_before);
	let boundary: string | null = null;
	if (cursorId) {
		const cursor = await findOne("payment_receipts", [
			{ field: "id", value: cursorId },
		]);
		if (!cursor) throw new InvalidCursorError(cursorParam);
		boundary = cursor.id;
	}

	const collected: PaymentReceiptResponse[] = [];
	for (;;) {
		const batch = await findMany(
			"payment_receipts",
			boundary
				? [
						...filters,
						{
							field: "id",
							value: boundary,
							operator: backward ? "gt" : "lt",
						},
					]
				: filters,
			{
				limit: RECEIPT_SCAN_BATCH,
				sortBy: { field: "id", direction: backward ? "asc" : "desc" },
			},
		);
		const receipts = batch.map(asReceiptFields);
		const links = await resolveReceiptLinks(adapter, receipts);
		for (const row of receipts) {
			const receipt = toPaymentReceiptResponse(
				row,
				links.get(row.id) ?? { fundsBalance: false, customerId: null },
				lineOptions,
			);
			if (!query.status || receipt.status === query.status) {
				collected.push(receipt);
			}
		}
		const last = batch.at(-1);
		if (
			collected.length > query.limit ||
			batch.length < RECEIPT_SCAN_BATCH ||
			!last
		) {
			break;
		}
		boundary = last.id;
	}

	const page = collected.slice(0, query.limit);
	return {
		object: "list",
		data: backward ? page.reverse() : page,
		has_more: collected.length > query.limit,
	};
};

export type PaymentReceiptCreditInput = {
	receiptId: string;
	customerId: string;
	applyToInvoiceId?: string;
	bestEffort?: boolean;
	phoneNumber?: string;
};

export type PaymentReceiptCredit = {
	receipt: PaymentReceiptResponse;
	record: PaymentReceiptRecord;
	paymentIntent: PaymentIntentResponse;
	transaction: TransactionResponse | null;
	application: CustomerBalanceApplication | null;
	events: EventResponse[];
	created: boolean;
};

export const creditPaymentReceipt = async (
	internalAdapter: InternalAdapter,
	adapter: DBAdapter,
	input: PaymentReceiptCreditInput,
	writer: BalanceWriter,
): Promise<PaymentReceiptCredit> =>
	runWithTransaction(
		adapter,
		async (): Promise<PaymentReceiptCredit> => {
			const publicReceiptId = addPrefix(
				"payment_receipts",
				stripPrefix(input.receiptId),
			);
			const siblings =
				adapter.findMany !== undefined
					? (
							await lockReceiptWithTransactionSiblings(
								adapter,
								stripPrefix(input.receiptId),
								writer.paymentRegistry,
							)
						).siblings
					: [];
			const row = await getAdapterOperations(adapter).update(
				"payment_receipts",
				[{ field: "id", value: input.receiptId }],
				{ updated_at: realClock.now() },
			);
			if (!row) {
				throw new ApiError(
					`No payment receipt found with id: '${publicReceiptId}'`,
					"PAYMENT_RECEIPT_NOT_FOUND",
					404,
				);
			}

			if (row.payment_intent_id || row.matched_invoice_id) {
				const linkedIntent = row.payment_intent_id
					? await internalAdapter.findPaymentIntentById(row.payment_intent_id)
					: null;
				if (
					linkedIntent &&
					isBalanceFundingIntent(linkedIntent) &&
					stripPrefix(linkedIntent.customer_id) ===
						stripPrefix(input.customerId) &&
					(!input.applyToInvoiceId ||
						row.matched_invoice_id === stripPrefix(input.applyToInvoiceId))
				) {
					const record =
						await internalAdapter.findPaymentReceiptById(publicReceiptId);
					if (!record)
						throw new Error(`Payment receipt ${publicReceiptId} disappeared`);
					return {
						receipt: toPaymentReceiptResponse(
							record,
							{
								fundsBalance: true,
								customerId: linkedIntent.customer_id,
							},
							paymentLineOptionsFor(writer.paymentRegistry),
						),
						record,
						paymentIntent: linkedIntent,
						transaction: row.transaction_record_id
							? await internalAdapter.findTransactionById(
									row.transaction_record_id,
								)
							: null,
						application: null,
						events: [],
						created: false,
					};
				}
				throw new ApiError(
					row.matched_invoice_id
						? `Payment receipt ${publicReceiptId} is already applied to invoice ${addPrefix("invoices", row.matched_invoice_id)}`
						: `Payment receipt ${publicReceiptId} is already applied to customer ${linkedIntent?.customer_id ?? "unknown"}`,
					"PAYMENT_RECEIPT_ALREADY_APPLIED",
					409,
					row.matched_invoice_id
						? { invoice_id: addPrefix("invoices", row.matched_invoice_id) }
						: { customer_id: linkedIntent?.customer_id ?? null },
				);
			}

			if (
				z
					.object({
						verification: z.object({
							reason: z.literal("conflicting_confirmations"),
						}),
					})
					.safeParse(row.raw).success
			) {
				throw new ApiError(
					`Payment receipt ${publicReceiptId} has conflicting confirmations from the payment provider`,
					"PAYMENT_RECEIPT_CONFLICTING",
					409,
				);
			}
			if (isUnverifiedPaymentReceipt(asReceiptFields(row))) {
				throw new ApiError(
					`Payment receipt ${publicReceiptId} is not yet confirmed by the payment provider`,
					"PAYMENT_RECEIPT_UNVERIFIED",
					409,
				);
			}
			await assertNoOutstandingRelocatedTransfer(adapter, row, {
				paymentRegistry: writer.paymentRegistry,
				lockedSiblings: siblings,
			});

			const recordedBy =
				(
					await internalAdapter.findPaymentIntentByProviderTransactionId(
						row.provider,
						row.provider_transaction_id,
					)
				)?.id ??
				(
					await internalAdapter.findTransactionByProviderReference({
						provider: row.provider,
						reference: row.provider_transaction_id,
					})
				)?.payment_intent_id ??
				null;
			if (recordedBy) {
				const paymentIntentId = addPrefix(
					"payment_intents",
					stripPrefix(recordedBy),
				);
				throw new ApiError(
					`Payment receipt ${publicReceiptId} is already recorded by payment intent ${paymentIntentId}`,
					"PAYMENT_RECEIPT_ALREADY_APPLIED",
					409,
					{ payment_intent_id: paymentIntentId },
				);
			}

			const target = input.applyToInvoiceId
				? await getAdapterOperations(adapter).findOne("invoices", [
						{ field: "id", value: input.applyToInvoiceId },
					])
				: null;
			if (input.applyToInvoiceId && !target) {
				throw new ApiError(
					`No invoice found with id: '${input.applyToInvoiceId}'`,
					"INVOICE_NOT_FOUND",
					404,
				);
			}
			if (target && target.customer_id !== stripPrefix(input.customerId)) {
				throw new ApiError(
					`Invoice ${addPrefix("invoices", target.id)} belongs to customer ${addPrefix("customers", target.customer_id)}; set customer to ${addPrefix("customers", target.customer_id)}`,
					"INVOICE_CUSTOMER_MISMATCH",
					400,
				);
			}
			const locked = target
				? await lockInvoiceForBalance(internalAdapter, adapter, target.id)
				: null;
			const customer =
				locked?.customer ?? (await lockCustomer(adapter, input.customerId));
			const invoice = locked?.invoice ?? null;
			if (customer.deleted) {
				throw new ApiError(
					`No customer found with id: '${input.customerId}'`,
					"CUSTOMER_NOT_FOUND",
					404,
				);
			}
			const customerId = addPrefix("customers", customer.id);
			const invoiceAcceptsBalance =
				invoice !== null && SETTLEABLE_STATUSES.includes(invoice.status);
			if (invoice && !invoiceAcceptsBalance && !input.bestEffort) {
				throw new ApiError(
					`Invoice ${addPrefix("invoices", invoice.id)} is ${invoice.status}; only ${SETTLEABLE_STATUSES.join(" or ")} invoices accept a balance`,
					"INVOICE_NOT_OPEN",
					409,
				);
			}

			const receiptNumber = row.provider_transaction_id;
			const description = `Receipt ${receiptNumber}`;
			const created = await internalAdapter.createPaymentIntent(
				{
					amount: row.amount,
					currency: row.currency,
					phone_number: row.raw.verifiedIncoming
						? undefined
						: (input.phoneNumber ??
							storedPhone(row.normalized_payer_phone_number ?? "") ??
							customer.phone_number ??
							row.payer_phone_number.slice(0, 20)),
					customer_id: customerId,
					provider: row.provider,
					description: `${description} kept as customer balance`,
					metadata: {
						kind: "balance_funding",
						payment_receipt_id: publicReceiptId,
					},
				},
				{ receivedPayment: true },
			);
			const transitioned =
				await internalAdapter.updatePaymentIntentStatusIfCurrent(
					created.id,
					BALANCE_FUNDING_SUCCEEDABLE_STATUSES,
					{
						status: PaymentIntentStatus.SUCCEEDED,
						completed_at: row.occurred_at,
					},
				);
			if (!transitioned) {
				throw new Error(
					`Balance-funding payment intent ${created.id} left REQUIRES_CONFIRMATION before it succeeded`,
				);
			}
			const attempt = await settleUnsolicitedAttempt(
				{ adapter, internalAdapter, paymentRegistry: writer.paymentRegistry },
				transitioned,
				receiptNumber,
				publicReceiptId,
				{
					provider: row.provider || undefined,
					account: row.account || undefined,
					paid: receiptPaidAsset(
						writer.paymentRegistry,
						row,
						transitioned.test_clock_id != null,
					),
					providerMetadata: {
						payment_receipt_id: publicReceiptId,
						provider_receipt_number: receiptNumber,
					},
				},
			);
			const paymentIntent =
				(await internalAdapter.findPaymentIntentById(created.id)) ??
				transitioned;

			const transactionMetadata: Metadata = {
				payment_receipt_id: publicReceiptId,
			};
			if (invoice) transactionMetadata.invoice_number = invoice.number;
			const transaction = await internalAdapter.createTransaction({
				customer_id: customerId,
				payment_intent_id: paymentIntent.id,
				amount: row.amount,
				currency: paymentIntent.currency,
				type: Transaction.PAYMENT,
				status: TransactionStatus.COMPLETED,
				provider: row.provider,
				provider_reference: receiptNumber,
				provider_metadata: { payment_receipt_id: publicReceiptId },
				description: `Receipt ${receiptNumber} kept as customer balance`,
				metadata: transactionMetadata,
			});

			const settledAt = realClock.now();
			const credit = await creditBalance(
				internalAdapter,
				adapter,
				{
					customerId,
					type: "PAYMENT_RECEIPT",
					amount: row.amount,
					currency: paymentIntent.currency,
					paymentReceiptId: publicReceiptId,
					paymentIntentId: paymentIntent.id,
					transactionId: transaction.id,
					fundedByProvider: ledgerNetwork(row.provider),
					settlementStep: providerAmountStep(
						writer.paymentRegistry?.router(),
						row.provider,
						paymentIntent.currency,
					),
					effectiveAt: row.occurred_at,
					postedAt: settledAt,
					description,
				},
				writer,
			);

			const application =
				invoice && invoiceAcceptsBalance
					? await applyBalanceToInvoice(
							internalAdapter,
							adapter,
							{
								invoiceId: addPrefix("invoices", invoice.id),
								receiptAmount: row.raw.verifiedIncoming
									? money(row.amount, row.currency)
									: undefined,
								onPaymentInProgress: input.bestEffort ? "skip" : "throw",
							},
							writer,
						)
					: null;

			const receiptUpdate: Parameters<
				InternalAdapter["updatePaymentReceipt"]
			>[1] = {
				payment_intent_id: paymentIntent.id,
				transaction_record_id: transaction.id,
				settled_at: settledAt,
			};
			if (invoice && application && application.applied > 0) {
				receiptUpdate.matched_invoice_id = invoice.id;
			}
			const record = await internalAdapter.updatePaymentReceipt(
				row.id,
				receiptUpdate,
			);
			await recordReceiptAllocation(adapter, {
				receiptId: row.id,
				paymentIntentId: paymentIntent.id,
				attemptId: attempt?.id ?? null,
				amount: row.amount,
				currency: paymentIntent.currency,
				settledAt,
			});
			const receipt = toPaymentReceiptResponse(
				record,
				{
					fundsBalance: true,
					customerId,
				},
				paymentLineOptionsFor(writer.paymentRegistry),
			);

			const requestId = writer.requestId ?? undefined;
			const intentEvent = await internalAdapter.createEvent({
				type: EventsEnum.PAYMENT_INTENT_CREATED,
				data: { payment_intent: paymentIntent },
				object_type: "payment_intent",
				object_id: paymentIntent.id,
				api_version: writer.apiVersion,
				request_id: requestId,
				idempotency_key: generateEventIdempotencyKey(
					EventsEnum.PAYMENT_INTENT_CREATED,
					paymentIntent.id,
				),
			});
			const succeededEvent = await internalAdapter.createEvent({
				type: EventsEnum.PAYMENT_INTENT_SUCCEEDED,
				data: { payment_intent: paymentIntent },
				object_type: "payment_intent",
				object_id: paymentIntent.id,
				api_version: writer.apiVersion,
				request_id: requestId,
				idempotency_key: generateEventIdempotencyKey(
					EventsEnum.PAYMENT_INTENT_SUCCEEDED,
					paymentIntent.id,
				),
			});
			const transactionEvent = await internalAdapter.createEvent({
				type: EventsEnum.TRANSACTION_CREATED,
				data: { transaction },
				object_type: "transaction",
				object_id: transaction.id,
				api_version: writer.apiVersion,
				request_id: requestId,
				idempotency_key: generateEventIdempotencyKey(
					EventsEnum.TRANSACTION_CREATED,
					transaction.id,
				),
			});
			const creditedEvent = await internalAdapter.createEvent({
				type: EventsEnum.PAYMENT_RECEIPT_CREDITED,
				data: { payment_receipt: receipt },
				object_type: "payment_receipt",
				object_id: receipt.id,
				api_version: writer.apiVersion,
				request_id: requestId,
				idempotency_key: generateEventIdempotencyKey(
					EventsEnum.PAYMENT_RECEIPT_CREDITED,
					receipt.id,
				),
			});

			return {
				receipt,
				record,
				paymentIntent,
				transaction,
				application,
				events: [
					intentEvent,
					succeededEvent,
					transactionEvent,
					...(credit.event ? [credit.event] : []),
					...(application?.events ?? []),
					creditedEvent,
				],
				created: true,
			};
		},
		{ requireTransaction: true },
	);
