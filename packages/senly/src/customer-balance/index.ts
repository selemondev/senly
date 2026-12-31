import { ApiError } from "@senly/errors";
import { createLogContext } from "@senly/logger";
import { invoiceLifecycle } from "@senly/machines/invoice/invoice.transition.machine";
import type { Currency, Money } from "@senly/shared";
import {
	EventsEnum,
	InvoiceStatus,
	LedgerAccount,
	LedgerDirection,
	PaymentIntentStatus,
	RefundStatus,
} from "@senly/shared";
import * as z from "zod";

import { generateEventIdempotencyKey } from "@/core/api/utils/generate-event-idempotency-key";
import { runPostCommitEffects } from "@/core/api/utils/post-commit-effects";
import { runInSavepoint, runWithTransaction } from "@/core/context";
import { now, realClock } from "@/core/context/clock";
import { createCursorPager } from "@/core/db/adapters/internal/pagination";
import { type AdapterOperations, getAdapterOperations } from "@/core/db/hooks";
import { addPrefix, stripPrefix } from "@/core/db/utils";
import { isUniqueConstraintViolation } from "@/core/idempotency";
import {
	accrualRecoveryTaxPortion,
	invoicePaymentTax,
} from "@/core/invoices/invoice-vat";
import {
	balanceAppliedPosting,
	balanceFundedPosting,
	balanceReturnedPosting,
	creditNoteCreditedPosting,
	creditNoteVoidedPosting,
	creditsDebitedPosting,
	creditsGrantedPosting,
	type LedgerGroup,
	type LedgerNetwork,
	parseVatBasis,
	postLedgerGroup,
	providerCreditedToBalancePosting,
	prorationCreditedPosting,
	refundReclaimedPosting,
	withDeferredFirst,
	withRoundingRestored,
	withRoundingReturned,
} from "@/core/ledger";
import { ledgerNetwork } from "@/core/payments/ledger-network";
import {
	defaultAmountStep,
	quantizeToAmountStep,
} from "@/core/payments/money-scale";
import type {
	CustomerBalanceTransactionListResponse,
	CustomerBalanceTransactionResponse,
	EventResponse,
	InvoiceResponse,
} from "@/core/schemas";
import {
	restoreSubscriptionAfterPayment,
	runSubscriptionRestoredEffects,
	type SubscriptionStatusChange,
} from "@/core/subscriptions/dunning";
import type { InternalAdapter, PaymentContext } from "@/core/types/context";
import type { DBAdapter, Where } from "@/core/types/db/adapter";
import type {
	DbCustomer,
	DbCustomerBalanceTransaction,
	DbPaymentIntent,
	DbInvoice,
} from "@/core/types/db/schema/db";
import { exactInteger } from "@/core/utils/exact-integer";
import type { Metadata } from "@/core/utils/metadata";

const MAX_MOVEMENT = 2_147_483_647;
const OPEN_INVOICE_PAGE = 100;
const BALANCE_SOURCE_TYPE = "customer_balance_transaction";

export const BALANCE_FUNDING_INTENT_KIND = "balance_funding";

const APPLICABLE_INVOICE_STATUSES: string[] = invoiceLifecycle.sources({
	type: "PAY",
});

const IN_FLIGHT_INTENT_STATUSES: string[] = [
	PaymentIntentStatus.PROCESSING,
	PaymentIntentStatus.REQUIRES_ACTION,
];

export const UNSENT_INTENT_STATUSES: string[] = [
	PaymentIntentStatus.REQUIRES_CONFIRMATION,
	PaymentIntentStatus.FAILED,
];

export interface CustomerBalanceWriter {
	apiVersion: string;
	requestId?: string | null;
}

export interface CreditBalanceInput {
	customerId: string;
	type:
		| "PRORATION_CREDIT"
		| "PAYMENT_RECEIPT"
		| "ADJUSTMENT"
		| "REFUND_RETURNED"
		| "PAYOUT_RETURNED"
		| "CREDIT_NOTE";
	amount: number;
	currency: Currency;
	tax?: number;
	invoiceId?: string;
	subscriptionId?: string;
	paymentReceiptId?: string;
	paymentIntentId?: string;
	transactionId?: string;
	refundId?: string;
	payoutId?: string;
	idempotencyKey?: string;
	description?: string;
	metadata?: Metadata;
	fundedByProvider?: LedgerNetwork;
	effectiveAt?: Date | null;
	postedAt?: Date | null;
	settlementStep?: number;
}

export interface DebitBalanceInput {
	customerId: string;
	type: "ADJUSTMENT" | "REFUND" | "PAYOUT" | "CREDIT_NOTE_VOID";
	amount: number;
	currency: Currency;
	tax?: number;
	invoiceId?: string;
	refundId?: string;
	payoutId?: string;
	paymentIntentId?: string;
	idempotencyKey?: string;
	description?: string;
	metadata?: Metadata;
	reversesMovementId?: string;
}

export interface CustomerBalanceMovement {
	transaction: CustomerBalanceTransactionResponse;
	event: EventResponse | null;
	created: boolean;
}

export interface CustomerBalanceApplication {
	applied: number;
	invoice: InvoiceResponse;
	transaction: CustomerBalanceTransactionResponse | null;
	events: EventResponse[];
	restored: SubscriptionStatusChange | null;
}

export interface CustomerBalanceApplications {
	applications: CustomerBalanceApplication[];
	events: EventResponse[];
}

export type CustomerBalanceEffectsInput =
	| { event: EventResponse | null }
	| { events: EventResponse[]; applications?: CustomerBalanceApplication[] };

export interface InvoiceFinalizationBalance extends CustomerBalanceWriter {
	events: EventResponse[];
}

export interface FinalizationBalanceApplication {
	invoice: DbInvoice;
	transaction: CustomerBalanceTransactionResponse;
	events: EventResponse[];
}

type MovementType =
	| CreditBalanceInput["type"]
	| DebitBalanceInput["type"]
	| "INVOICE_APPLIED"
	| "INVOICE_VOID_RETURNED"
	| "REFUND_RECLAIMED"
	| "PAYOUT_RECLAIMED";

interface MovementInsert {
	type: MovementType;
	amount: number;
	currency: Currency;
	invoiceId?: string;
	subscriptionId?: string;
	paymentReceiptId?: string;
	paymentIntentId?: string;
	refundId?: string;
	payoutId?: string;
	idempotencyKey?: string;
	description?: string | null;
	metadata?: Metadata;
}

const prefixed = (
	model: Parameters<typeof addPrefix>[0],
	id: string | null | undefined,
): string | null => (id ? addPrefix(model, id) : null);

export const customerBalanceTransactionResponse = (
	row: DbCustomerBalanceTransaction,
): CustomerBalanceTransactionResponse => ({
	id: addPrefix("customer_balance_transactions", row.id),
	object: "customer_balance_transaction",
	customer_id: addPrefix("customers", row.customer_id),
	amount: exactInteger(row.amount),
	ending_balance: exactInteger(row.ending_balance),
	type: row.type,
	currency: row.currency,
	description: row.description ?? null,
	// SAFETY: customer_balance_transactions.metadata is persisted only from validated Metadata objects.
	metadata: (row.metadata ?? {}) as Metadata,
	invoice_id: prefixed("invoices", row.invoice_id),
	subscription_id: prefixed("subscriptions", row.subscription_id),
	payment_receipt_id: prefixed("payment_receipts", row.payment_receipt_id),
	payment_intent_id: prefixed("payment_intents", row.payment_intent_id),
	refund_id: prefixed("refunds", row.refund_id),
	payout_id: prefixed("payouts", row.payout_id),
	created_at: Math.floor(row.created_at.getTime() / 1000),
});

const balanceFundingMetadataSchema = z.object({
	kind: z.literal(BALANCE_FUNDING_INTENT_KIND),
});

export const isBalanceFundingIntent = (paymentIntent: {
	metadata?: Metadata | DbPaymentIntent["metadata"] | null;
}): boolean =>
	balanceFundingMetadataSchema.safeParse(paymentIntent.metadata).success;

export const stalePaymentIntentAmount = async (
	internalAdapter: InternalAdapter,
	paymentIntentId: string,
): Promise<ApiError | null> => {
	const intent = await internalAdapter.findPaymentIntentById(paymentIntentId);
	if (!intent?.invoice_id) return null;
	const invoice = await internalAdapter.findInvoiceById(intent.invoice_id);
	if (
		!invoice ||
		!APPLICABLE_INVOICE_STATUSES.includes(invoice.status) ||
		intent.amount <= invoice.amount_due
	) {
		return null;
	}
	return new ApiError(
		`Payment intent '${intent.id}' is for ${intent.amount}, but invoice '${invoice.id}' now has only ${invoice.amount_due} due; pay the invoice's current amount due instead.`,
		"PAYMENT_INTENT_AMOUNT_STALE",
		409,
		{
			invoice_id: invoice.id,
			amount: intent.amount,
			amount_due: invoice.amount_due,
		},
	);
};

const assertMovementAmount = (amount: number): void => {
	if (!Number.isInteger(amount) || amount <= 0 || amount > MAX_MOVEMENT) {
		throw new ApiError(
			`A customer balance movement must be a whole number of minor units between 1 and ${MAX_MOVEMENT}; got ${amount}.`,
			"INVALID_AMOUNT",
			400,
		);
	}
};

const requireReference = (
	value: string | undefined,
	name: string,
	type: MovementType,
): string => {
	if (!value) {
		throw new Error(`A ${type} balance movement requires ${name}.`);
	}
	return stripPrefix(value);
};

export const lockCustomer = async (
	adapter: DBAdapter,
	customerId: string,
): Promise<DbCustomer> => {
	const customer = await getAdapterOperations(adapter).update(
		"customers",
		[{ field: "id", value: customerId }],
		{ updated_at: realClock.now() },
	);
	if (!customer) {
		throw new ApiError(
			`No customer found with id: '${customerId}'`,
			"CUSTOMER_NOT_FOUND",
			404,
		);
	}
	return customer;
};

const lockInvoice = async (
	ops: AdapterOperations,
	invoiceId: string,
): Promise<DbInvoice> => {
	const invoice = await ops.update(
		"invoices",
		[{ field: "id", value: invoiceId }],
		{ updated_at: realClock.now() },
	);
	if (!invoice) {
		throw new ApiError(
			`No invoice found with id: '${invoiceId}'`,
			"INVOICE_NOT_FOUND",
			404,
		);
	}
	return invoice;
};

const lockInvoiceSubscriptions = async (
	internalAdapter: InternalAdapter,
	invoices: DbInvoice[],
): Promise<void> => {
	const subscriptionIds = [
		...new Set(
			invoices.flatMap((invoice) =>
				invoice.subscription_id ? [invoice.subscription_id] : [],
			),
		),
	].sort();
	for (const subscriptionId of subscriptionIds) {
		await internalAdapter.lockSubscription(subscriptionId);
	}
};

export const lockInvoiceForBalance = async (
	internalAdapter: InternalAdapter,
	adapter: DBAdapter,
	invoiceId: string,
): Promise<{ invoice: DbInvoice; customer: DbCustomer }> => {
	const ops = getAdapterOperations(adapter);
	const found = await ops.findOne("invoices", [
		{ field: "id", value: invoiceId },
	]);
	if (!found) {
		throw new ApiError(
			`No invoice found with id: '${invoiceId}'`,
			"INVOICE_NOT_FOUND",
			404,
		);
	}
	await lockInvoiceSubscriptions(internalAdapter, [found]);
	const customer = await lockCustomer(adapter, found.customer_id);
	return { invoice: await lockInvoice(ops, found.id), customer };
};

export const lockOpenInvoicesForBalance = async (
	internalAdapter: InternalAdapter,
	adapter: DBAdapter,
	input: { customerId: string; subscriptionId?: string },
): Promise<{ invoices: DbInvoice[]; customer: DbCustomer }> => {
	const ops = getAdapterOperations(adapter);
	const candidates: DbInvoice[] = [];
	let afterId: string | null = null;
	for (;;) {
		const filters: Where[] = [
			{ field: "customer_id", value: input.customerId },
			{ field: "status", value: APPLICABLE_INVOICE_STATUSES, operator: "in" },
			{ field: "amount_due", value: 0, operator: "gt" },
		];
		if (input.subscriptionId) {
			filters.push({ field: "subscription_id", value: input.subscriptionId });
		}
		if (afterId) {
			filters.push({ field: "id", value: afterId, operator: "gt" });
		}
		const page = await ops.findMany("invoices", filters, {
			limit: OPEN_INVOICE_PAGE,
			sortBy: { field: "id", direction: "asc" },
		});
		candidates.push(...page);
		if (page.length < OPEN_INVOICE_PAGE) break;
		afterId = page[page.length - 1]!.id;
	}
	await lockInvoiceSubscriptions(internalAdapter, candidates);
	const customer = await lockCustomer(adapter, input.customerId);
	const invoices: DbInvoice[] = [];
	for (const candidate of candidates) {
		invoices.push(await lockInvoice(ops, candidate.id));
	}
	return { invoices, customer };
};

const uniqueMovementFilter = (
	customerId: string,
	movement: MovementInsert,
): Where[][] => {
	const filters: Where[][] = [];
	const byType = (field: string, value: string | undefined) => {
		if (value) {
			filters.push([
				{ field, value },
				{ field: "type", value: movement.type },
			]);
		}
	};
	switch (movement.type) {
		case "PRORATION_CREDIT":
			byType("subscription_id", movement.subscriptionId);
			break;
		case "PAYMENT_RECEIPT":
			byType("payment_receipt_id", movement.paymentReceiptId);
			break;
		case "REFUND":
		case "REFUND_RETURNED":
		case "REFUND_RECLAIMED":
			byType("refund_id", movement.refundId);
			break;
		case "PAYOUT":
		case "PAYOUT_RETURNED":
		case "PAYOUT_RECLAIMED":
			byType("payout_id", movement.payoutId);
			break;
		default:
			break;
	}
	if (movement.idempotencyKey) {
		filters.push([
			{ field: "customer_id", value: customerId },
			{ field: "idempotency_key", value: movement.idempotencyKey },
		]);
	}
	return filters;
};

const findExistingMovement = async (
	ops: AdapterOperations,
	customerId: string,
	movement: MovementInsert,
): Promise<DbCustomerBalanceTransaction | null> => {
	for (const filter of uniqueMovementFilter(customerId, movement)) {
		const existing = await ops.findOne("customer_balance_transactions", filter);
		if (existing) return existing;
	}
	return null;
};

const insertMovement = async (
	ops: AdapterOperations,
	customer: DbCustomer,
	movement: MovementInsert,
	previous: DbCustomerBalanceTransaction | null,
): Promise<{ row: DbCustomerBalanceTransaction; created: boolean }> => {
	const currentTime = now();
	const createdAt =
		previous && currentTime.getTime() <= previous.created_at.getTime()
			? new Date(previous.created_at.getTime() + 1)
			: currentTime;
	try {
		const row = await runInSavepoint(() =>
			ops.create("customer_balance_transactions", {
				customer_id: customer.id,
				amount: movement.amount,
				currency: movement.currency,
				ending_balance: exactInteger(endingBalance(previous) + movement.amount),
				type: movement.type,
				description: movement.description ?? null,
				metadata: movement.metadata ?? {},
				idempotency_key: movement.idempotencyKey ?? null,
				invoice_id: movement.invoiceId ?? null,
				subscription_id: movement.subscriptionId ?? null,
				payment_receipt_id: movement.paymentReceiptId ?? null,
				payment_intent_id: movement.paymentIntentId ?? null,
				refund_id: movement.refundId ?? null,
				payout_id: movement.payoutId ?? null,
				created_at: createdAt,
			}),
		);
		return { row, created: true };
	} catch (error) {
		if (!isUniqueConstraintViolation(error)) throw error;
		const winner = await findExistingMovement(ops, customer.id, movement);
		if (!winner) throw error;
		return { row: winner, created: false };
	}
};

export const readCustomerBalance = async (
	ops: Pick<AdapterOperations, "findOne">,
	customerId: string,
	currency: Currency,
): Promise<number> => {
	const row = await ops.findOne("customer_balances", [
		{ field: "customer_id", value: customerId },
		{ field: "currency", value: currency },
	]);
	return row ? exactInteger(row.balance) : 0;
};

const latestMovement = async (
	ops: Pick<AdapterOperations, "findMany">,
	customerId: string,
	currency: Currency,
): Promise<DbCustomerBalanceTransaction | null> => {
	const [latest] = await ops.findMany(
		"customer_balance_transactions",
		[
			{ field: "customer_id", value: customerId },
			{ field: "currency", value: currency },
		],
		{ limit: 1, sortBy: { field: "created_at", direction: "desc" } },
	);
	return latest ?? null;
};

const endingBalance = (row: DbCustomerBalanceTransaction | null) =>
	row ? exactInteger(row.ending_balance) : 0;

const assertNoBalanceDrift = async (
	ops: Pick<AdapterOperations, "findMany">,
	customerId: string,
	currency: Currency,
	cachedBalance: number,
	writer: CustomerBalanceWriter,
	knownExpected?: number,
): Promise<void> => {
	const expectedBalance =
		knownExpected ??
		endingBalance(await latestMovement(ops, customerId, currency));
	if (cachedBalance === expectedBalance) return;
	const customerRef = addPrefix("customers", customerId);
	const message = `Customer '${customerRef}' ${currency} balance cache (${cachedBalance}) differs from latest ending_balance (${expectedBalance}).`;
	createLogContext({
		domain: "customer_balance",
		action: "debit",
		outcome: "failed",
		request: { requestId: writer.requestId ?? null },
	}).error(new Error(message), {
		details: {
			code: "CUSTOMER_BALANCE_DRIFT",
			customer_id: customerRef,
			currency,
			cached_balance: cachedBalance,
			expected_balance: expectedBalance,
		},
	});
	throw new ApiError(message, "CUSTOMER_BALANCE_DRIFT", 500, {
		customer_id: customerRef,
		currency,
		cached_balance: cachedBalance,
		expected_balance: expectedBalance,
	});
};

const creditCustomerBalanceRow = async (
	ops: AdapterOperations,
	customerId: string,
	currency: Currency,
	amount: number,
): Promise<number> => {
	const incremented = await ops.increment(
		"customer_balances",
		[
			{ field: "customer_id", value: customerId },
			{ field: "currency", value: currency },
		],
		"balance",
		amount,
	);
	if (incremented !== null) return incremented;
	try {
		const created = await runInSavepoint(() =>
			ops.create("customer_balances", {
				customer_id: customerId,
				currency,
				balance: amount,
				updated_at: realClock.now(),
			}),
		);
		return exactInteger(created.balance);
	} catch (error) {
		if (!isUniqueConstraintViolation(error)) throw error;
		const retried = await ops.increment(
			"customer_balances",
			[
				{ field: "customer_id", value: customerId },
				{ field: "currency", value: currency },
			],
			"balance",
			amount,
		);
		if (retried === null) throw error;
		return retried;
	}
};

type MovementPosting = (row: {
	id: string;
	currency: Currency;
}) => LedgerGroup | Promise<LedgerGroup>;

const recordMovement = async (
	internalAdapter: InternalAdapter,
	adapter: DBAdapter,
	customer: DbCustomer,
	movement: MovementInsert,
	posting: MovementPosting | null,
	writer: CustomerBalanceWriter,
): Promise<CustomerBalanceMovement & { balance: number }> => {
	const ops = getAdapterOperations(adapter);
	const balance = await readCustomerBalance(
		ops,
		customer.id,
		movement.currency,
	);
	const previous = await latestMovement(ops, customer.id, movement.currency);
	if (movement.amount < 0) {
		await assertNoBalanceDrift(
			ops,
			customer.id,
			movement.currency,
			balance,
			writer,
			endingBalance(previous),
		);
	}
	const expectedBalance = exactInteger(balance + exactInteger(movement.amount));
	const { row, created } = await insertMovement(
		ops,
		customer,
		movement,
		previous,
	);
	const transaction = customerBalanceTransactionResponse(row);
	if (!created) return { transaction, event: null, created, balance };

	const updated =
		movement.amount < 0
			? await ops.increment(
					"customer_balances",
					[
						{ field: "customer_id", value: customer.id },
						{ field: "currency", value: movement.currency },
						{ field: "balance", value: -movement.amount, operator: "gte" },
					],
					"balance",
					movement.amount,
				)
			: await creditCustomerBalanceRow(
					ops,
					customer.id,
					movement.currency,
					movement.amount,
				);
	if (updated === null) {
		throw new ApiError(
			`The customer's balance is ${balance}, less than the debit of ${-movement.amount}.`,
			"CUSTOMER_BALANCE_INSUFFICIENT",
			409,
			{ balance },
		);
	}
	if (updated !== expectedBalance) {
		throw new Error(
			`Customer ${customer.id} balance moved outside its row lock: expected ${expectedBalance}, read ${updated}.`,
		);
	}
	if (posting) {
		await postLedgerGroup(
			adapter,
			await posting({ id: row.id, currency: row.currency }),
		);
	}
	return {
		transaction,
		event: await internalAdapter.createEvent({
			type: EventsEnum.CUSTOMER_BALANCE_TRANSACTION_CREATED,
			data: { customer_balance_transaction: transaction },
			object_type: "customer_balance_transaction",
			object_id: row.id,
			api_version: writer.apiVersion,
			request_id: writer.requestId ?? undefined,
			idempotency_key: generateEventIdempotencyKey(
				EventsEnum.CUSTOMER_BALANCE_TRANSACTION_CREATED,
				row.id,
			),
		}),
		created,
		balance: updated,
	};
};

const creditPosting = (
	adapter: DBAdapter,
	input: CreditBalanceInput,
): MovementPosting | null => {
	switch (input.type) {
		case "PRORATION_CREDIT":
			return ({ id, currency }) =>
				withDeferredFirst(
					adapter,
					input.subscriptionId
						? { subscriptionId: stripPrefix(input.subscriptionId) }
						: null,
					prorationCreditedPosting({
						amount: input.amount,
						currency,
						tax: input.tax ?? 0,
						sourceId: id,
					}),
				);
		case "PAYMENT_RECEIPT": {
			const paymentIntentId = requireReference(
				input.paymentIntentId,
				"paymentIntentId",
				input.type,
			);
			const network = input.fundedByProvider;
			if (!network) {
				throw new Error(
					`A ${input.type} balance movement requires fundedByProvider.`,
				);
			}
			return ({ currency }) => {
				const step = input.settlementStep ?? defaultAmountStep(currency);
				const group = balanceFundedPosting({
					amount: input.amount,
					currency,
					network,
					settlementExcess:
						quantizeToAmountStep(input.amount, step) - input.amount,
					sourceId: paymentIntentId,
					transactionId:
						input.transactionId && stripPrefix(input.transactionId),
					effectiveAt: input.effectiveAt,
				});
				if (input.postedAt) {
					group.createdAt = input.postedAt;
				}
				return group;
			};
		}
		case "ADJUSTMENT":
			return ({ id, currency }) =>
				input.fundedByProvider
					? providerCreditedToBalancePosting({
							amount: input.amount,
							currency,
							network: input.fundedByProvider,
							sourceId: id,
						})
					: creditsGrantedPosting({
							amount: input.amount,
							currency,
							tax: input.tax,
							sourceId: id,
						});
		case "REFUND_RETURNED":
		case "PAYOUT_RETURNED":
			return null;
		case "CREDIT_NOTE":
			return async ({ id, currency }) => {
				const posting = creditNoteCreditedPosting({
					amount: input.amount,
					currency,
					tax: input.tax ?? 0,
					sourceId: id,
				});
				if (!input.invoiceId) return posting;
				const invoiceId = stripPrefix(input.invoiceId);
				return withDeferredFirst(
					adapter,
					{ invoiceId },
					await withRoundingReturned(adapter, invoiceId, posting),
				);
			};
	}
};

export const creditBalance = async (
	internalAdapter: InternalAdapter,
	adapter: DBAdapter,
	input: CreditBalanceInput,
	writer: CustomerBalanceWriter,
): Promise<CustomerBalanceMovement> =>
	runWithTransaction(
		adapter,
		async () => {
			assertMovementAmount(input.amount);
			const tax = input.tax ?? 0;
			if (
				!Number.isInteger(tax) ||
				(input.type !== "PRORATION_CREDIT" && (tax < 0 || tax > input.amount))
			) {
				throw new ApiError(
					`Balance credit tax must be a whole number between 0 and the amount ${input.amount}; got ${tax}.`,
					"INVALID_AMOUNT",
					400,
				);
			}
			const movement: MovementInsert = {
				type: input.type,
				amount: input.amount,
				currency: input.currency,
				invoiceId: input.invoiceId && stripPrefix(input.invoiceId),
				subscriptionId:
					input.type === "PRORATION_CREDIT"
						? requireReference(
								input.subscriptionId,
								"subscriptionId",
								input.type,
							)
						: input.subscriptionId && stripPrefix(input.subscriptionId),
				paymentReceiptId:
					input.type === "PAYMENT_RECEIPT" && !input.idempotencyKey
						? requireReference(
								input.paymentReceiptId,
								"paymentReceiptId",
								input.type,
							)
						: input.paymentReceiptId && stripPrefix(input.paymentReceiptId),
				paymentIntentId:
					input.paymentIntentId && stripPrefix(input.paymentIntentId),
				refundId:
					input.type === "REFUND_RETURNED"
						? requireReference(input.refundId, "refundId", input.type)
						: input.refundId && stripPrefix(input.refundId),
				payoutId:
					input.type === "PAYOUT_RETURNED"
						? requireReference(input.payoutId, "payoutId", input.type)
						: input.payoutId && stripPrefix(input.payoutId),
				idempotencyKey: input.idempotencyKey,
				description: input.description,
				metadata: input.metadata,
			};
			const posting = creditPosting(adapter, input);
			const ops = getAdapterOperations(adapter);
			const customer = await lockCustomer(adapter, input.customerId);
			if (
				customer.deleted &&
				(input.type === "ADJUSTMENT" || input.type === "PAYMENT_RECEIPT")
			) {
				throw new ApiError(
					`No customer found with id: '${input.customerId}'`,
					"CUSTOMER_NOT_FOUND",
					404,
				);
			}
			const existing = await findExistingMovement(ops, customer.id, movement);
			if (existing) {
				return {
					transaction: customerBalanceTransactionResponse(existing),
					event: null,
					created: false,
				};
			}
			const { transaction, event, created } = await recordMovement(
				internalAdapter,
				adapter,
				customer,
				movement,
				posting,
				writer,
			);
			return { transaction, event, created };
		},
		{ requireTransaction: true },
	);

export const debitBalance = async (
	internalAdapter: InternalAdapter,
	adapter: DBAdapter,
	input: DebitBalanceInput,
	writer: CustomerBalanceWriter,
): Promise<CustomerBalanceMovement> =>
	runWithTransaction(
		adapter,
		async () => {
			assertMovementAmount(input.amount);
			const movement: MovementInsert = {
				type: input.type,
				amount: -input.amount,
				currency: input.currency,
				invoiceId: input.invoiceId && stripPrefix(input.invoiceId),
				paymentIntentId:
					input.paymentIntentId && stripPrefix(input.paymentIntentId),
				refundId:
					input.type === "REFUND"
						? requireReference(input.refundId, "refundId", input.type)
						: input.refundId && stripPrefix(input.refundId),
				payoutId:
					input.type === "PAYOUT"
						? requireReference(input.payoutId, "payoutId", input.type)
						: input.payoutId && stripPrefix(input.payoutId),
				idempotencyKey: input.idempotencyKey,
				description: input.description,
				metadata: input.metadata,
			};
			const ops = getAdapterOperations(adapter);
			const customer = await lockCustomer(adapter, input.customerId);
			const existing = await findExistingMovement(ops, customer.id, movement);
			if (existing) {
				return {
					transaction: customerBalanceTransactionResponse(existing),
					event: null,
					created: false,
				};
			}
			const balance = await readCustomerBalance(
				ops,
				customer.id,
				input.currency,
			);
			await assertNoBalanceDrift(
				ops,
				customer.id,
				input.currency,
				balance,
				writer,
			);
			if (balance < input.amount) {
				throw new ApiError(
					`The customer's balance is ${balance}, less than the debit of ${input.amount}.`,
					"CUSTOMER_BALANCE_INSUFFICIENT",
					409,
					{ balance },
				);
			}
			const { transaction, event, created } = await recordMovement(
				internalAdapter,
				adapter,
				customer,
				movement,
				input.type === "ADJUSTMENT"
					? ({ id, currency }) =>
							creditsDebitedPosting({
								amount: input.amount,
								currency,
								tax: input.tax,
								sourceId: id,
							})
					: input.type === "CREDIT_NOTE_VOID"
						? async ({ id, currency }) => {
								const posting = creditNoteVoidedPosting({
									amount: input.amount,
									currency,
									tax: input.tax ?? 0,
									sourceId: id,
								});
								return input.reversesMovementId
									? withRoundingRestored(
											adapter,
											input.reversesMovementId,
											posting,
										)
									: posting;
							}
						: null,
				writer,
			);
			return { transaction, event, created };
		},
		{ requireTransaction: true },
	);

export const reclaimReturnedRefundBalance = async (
	internalAdapter: InternalAdapter,
	adapter: DBAdapter,
	input: {
		customerId: string;
		refundId: string;
		paymentIntentId: string;
		provider: string;
		amount: number;
		currency: Currency;
	},
	writer: CustomerBalanceWriter,
): Promise<{ reclaimed: number; event: EventResponse | null }> =>
	runWithTransaction(
		adapter,
		async () => {
			const ops = getAdapterOperations(adapter);
			const customer = await lockCustomer(adapter, input.customerId);
			const network = ledgerNetwork(input.provider);
			const movement: MovementInsert = {
				type: "REFUND_RECLAIMED",
				amount: 0,
				currency: input.currency,
				refundId: stripPrefix(input.refundId),
				paymentIntentId: stripPrefix(input.paymentIntentId),
				description: `Reclaimed: refund ${addPrefix("refunds", stripPrefix(input.refundId))} paid by ${network.name} after it was canceled`,
			};
			const existing = await findExistingMovement(ops, customer.id, movement);
			if (existing) return { reclaimed: -existing.amount, event: null };
			const balance = await readCustomerBalance(
				ops,
				customer.id,
				input.currency,
			);
			await assertNoBalanceDrift(
				ops,
				customer.id,
				input.currency,
				balance,
				writer,
			);
			const reclaimed = Math.min(input.amount, balance);
			if (reclaimed <= 0) return { reclaimed: 0, event: null };
			assertMovementAmount(reclaimed);
			const { event } = await recordMovement(
				internalAdapter,
				adapter,
				customer,
				{ ...movement, amount: -reclaimed },
				({ id, currency }) =>
					refundReclaimedPosting({
						amount: reclaimed,
						currency,
						network,
						sourceId: id,
					}),
				writer,
			);
			return { reclaimed, event };
		},
		{ requireTransaction: true },
	);

export const reclaimReturnedPayoutBalance = async (
	internalAdapter: InternalAdapter,
	adapter: DBAdapter,
	input: {
		customerId: string;
		payoutId: string;
		provider: string;
		amount: number;
		currency: Currency;
	},
	writer: CustomerBalanceWriter,
): Promise<{ reclaimed: number; event: EventResponse | null }> =>
	runWithTransaction(
		adapter,
		async () => {
			const ops = getAdapterOperations(adapter);
			const customer = await lockCustomer(adapter, input.customerId);
			const movement: MovementInsert = {
				type: "PAYOUT_RECLAIMED",
				amount: 0,
				currency: input.currency,
				payoutId: stripPrefix(input.payoutId),
				description: `Reclaimed: payout ${addPrefix("payouts", stripPrefix(input.payoutId))} paid by ${ledgerNetwork(input.provider).name} after its amount returned to the balance`,
			};
			const existing = await findExistingMovement(ops, customer.id, movement);
			if (existing) return { reclaimed: -existing.amount, event: null };
			const balance = await readCustomerBalance(
				ops,
				customer.id,
				input.currency,
			);
			await assertNoBalanceDrift(
				ops,
				customer.id,
				input.currency,
				balance,
				writer,
			);
			const reclaimed = Math.min(input.amount, balance);
			if (reclaimed <= 0) return { reclaimed: 0, event: null };
			assertMovementAmount(reclaimed);
			const { event } = await recordMovement(
				internalAdapter,
				adapter,
				customer,
				{ ...movement, amount: -reclaimed },
				null,
				writer,
			);
			return { reclaimed, event };
		},
		{ requireTransaction: true },
	);

interface LockedApplication {
	applied: number;
	before: DbInvoice;
	after: DbInvoice;
	balance: number;
	transaction: CustomerBalanceTransactionResponse | null;
	event: EventResponse | null;
	canceledIntentEvents: EventResponse[];
}

const cancelStaleUnsentIntents = async (
	internalAdapter: InternalAdapter,
	invoiceId: string,
	amountDue: number,
	writer: CustomerBalanceWriter,
): Promise<EventResponse[]> => {
	const events: EventResponse[] = [];
	for (const intent of await internalAdapter.findPaymentIntentsByInvoice(
		invoiceId,
	)) {
		if (
			!UNSENT_INTENT_STATUSES.includes(intent.status) ||
			intent.amount <= amountDue
		) {
			continue;
		}
		// SAFETY: intent.status was checked against UNSENT_INTENT_STATUSES above.
		const currentStatus = intent.status as PaymentIntentStatus;
		const canceled = await internalAdapter.updatePaymentIntentStatusIfCurrent(
			intent.id,
			[currentStatus],
			{
				status: PaymentIntentStatus.CANCELED,
				canceled_at: now(),
				metadata: {
					...intent.metadata,
					canceled_from_status: intent.status,
					cancellation_reason: "invoice_balance_applied",
				},
			},
		);
		if (!canceled) continue;
		events.push(
			await internalAdapter.createEvent({
				type: EventsEnum.PAYMENT_INTENT_CANCELED,
				data: { payment_intent: canceled },
				object_type: "payment_intent",
				object_id: stripPrefix(canceled.id),
				api_version: writer.apiVersion,
				request_id: writer.requestId ?? undefined,
				idempotency_key: generateEventIdempotencyKey(
					EventsEnum.PAYMENT_INTENT_CANCELED,
					canceled.id,
				),
			}),
		);
	}
	return events;
};

const applyToLockedInvoice = async (
	internalAdapter: InternalAdapter,
	adapter: DBAdapter,
	customer: DbCustomer,
	invoice: DbInvoice,
	options: {
		onPaymentInProgress: "throw" | "skip";
		idempotencyKey?: string;
		receiptAmount?: Money;
		settle: boolean;
	},
	writer: CustomerBalanceWriter,
): Promise<LockedApplication> => {
	const ops = getAdapterOperations(adapter);
	const balance = await readCustomerBalance(ops, customer.id, invoice.currency);
	const unchanged: LockedApplication = {
		applied: 0,
		before: invoice,
		after: invoice,
		balance,
		transaction: null,
		event: null,
		canceledIntentEvents: [],
	};
	if (!APPLICABLE_INVOICE_STATUSES.includes(invoice.status)) return unchanged;

	const [inFlight] = await ops.findMany(
		"payment_intents",
		[
			{ field: "invoice_id", value: invoice.id },
			{ field: "status", value: IN_FLIGHT_INTENT_STATUSES, operator: "in" },
		],
		{ limit: 1 },
	);
	if (inFlight) {
		if (options.onPaymentInProgress === "skip") return unchanged;
		const paymentIntentId = addPrefix("payment_intents", inFlight.id);
		throw new ApiError(
			`Invoice '${addPrefix("invoices", invoice.id)}' has payment '${paymentIntentId}' in progress; apply the balance after it ends.`,
			"INVOICE_PAYMENT_IN_PROGRESS",
			409,
			{ payment_intent_id: paymentIntentId },
		);
	}

	await assertNoBalanceDrift(
		ops,
		customer.id,
		invoice.currency,
		balance,
		writer,
	);

	const amountPaid = exactInteger(invoice.amount_paid);
	const total =
		exactInteger(invoice.total) - exactInteger(invoice.amount_credited);
	if (
		options.receiptAmount &&
		options.receiptAmount.currency !== invoice.currency
	)
		throw new ApiError(
			"The payment receipt and invoice use different currencies.",
			"CURRENCY_MISMATCH",
			409,
		);
	const applied = Math.min(
		balance,
		exactInteger(invoice.amount_due),
		options.receiptAmount?.amount ?? MAX_MOVEMENT,
		MAX_MOVEMENT,
	);
	if (applied <= 0) return unchanged;
	const nextPaid = exactInteger(amountPaid + applied);
	const nextDue = exactInteger(total - nextPaid);
	const nextApplied = exactInteger(
		exactInteger(invoice.balance_applied) + applied,
	);

	const movement: MovementInsert = {
		type: "INVOICE_APPLIED",
		amount: -applied,
		currency: invoice.currency,
		invoiceId: invoice.id,
		idempotencyKey:
			options.idempotencyKey ?? `invoice_applied:${invoice.id}:${amountPaid}`,
		description: `Applied to invoice ${invoice.number}`,
	};
	const existing = await findExistingMovement(ops, customer.id, movement);
	if (existing) {
		return {
			...unchanged,
			transaction: customerBalanceTransactionResponse(existing),
		};
	}

	const vatBasis = parseVatBasis(invoice.vat_basis);
	const recovery =
		vatBasis === "accrual"
			? await accrualRecoveryTaxPortion(
					adapter,
					{
						id: invoice.id,
						total: invoice.total,
						tax: invoice.tax,
						amount_paid: amountPaid,
						amount_credited: invoice.amount_credited,
						tax_credited: invoice.tax_credited,
					},
					applied,
					null,
				)
			: null;
	const tax = recovery
		? recovery.tax
		: await invoicePaymentTax(
				adapter,
				{
					id: invoice.id,
					total: invoice.total,
					tax: invoice.tax,
					amount_paid: amountPaid,
					amount_credited: invoice.amount_credited,
					tax_credited: invoice.tax_credited,
				},
				applied,
				null,
			);
	const recorded = await recordMovement(
		internalAdapter,
		adapter,
		customer,
		movement,
		({ id, currency }) =>
			balanceAppliedPosting({
				amount: applied,
				currency,
				tax,
				vatInvoice:
					vatBasis !== null
						? { vatBasis, hasRelief: recovery?.hasRelief ?? false }
						: null,
				sourceId: id,
			}),
		writer,
	);
	if (!recorded.created) {
		return { ...unchanged, transaction: recorded.transaction };
	}

	interface InvoiceBalancePatch {
		amount_paid: number;
		amount_due: number;
		balance_applied: number;
		status?: InvoiceStatus;
		paid_at?: Date;
	}
	const invoicePatch: InvoiceBalancePatch = {
		amount_paid: nextPaid,
		amount_due: nextDue,
		balance_applied: nextApplied,
	};
	if (options.settle && nextDue === 0) {
		invoicePatch.status = InvoiceStatus.PAID;
		invoicePatch.paid_at = now();
	}
	const after = await ops.update(
		"invoices",
		[
			{ field: "id", value: invoice.id },
			{
				field: "status",
				value: APPLICABLE_INVOICE_STATUSES,
				operator: "in",
			},
			{ field: "amount_paid", value: amountPaid },
		],
		invoicePatch,
	);
	if (!after) {
		throw new Error(
			`Invoice ${invoice.id} changed outside its row lock while the customer balance was applied.`,
		);
	}
	return {
		applied,
		before: invoice,
		after,
		balance: recorded.balance,
		transaction: recorded.transaction,
		event: recorded.event,
		canceledIntentEvents: await cancelStaleUnsentIntents(
			internalAdapter,
			invoice.id,
			nextDue,
			writer,
		),
	};
};

const completeApplication = async (
	internalAdapter: InternalAdapter,
	locked: LockedApplication,
	writer: CustomerBalanceWriter,
): Promise<CustomerBalanceApplication> => {
	const invoice = await internalAdapter.findInvoiceById(locked.after.id);
	if (!invoice) {
		throw new Error(`Invoice ${locked.after.id} disappeared mid-update.`);
	}
	if (locked.applied === 0) {
		return {
			applied: 0,
			invoice,
			transaction: locked.transaction,
			events: [],
			restored: null,
		};
	}
	const events: EventResponse[] = [
		...(locked.event ? [locked.event] : []),
		...locked.canceledIntentEvents,
	];
	const requestId = writer.requestId ?? undefined;
	const paid =
		locked.after.status === InvoiceStatus.PAID &&
		locked.before.status !== InvoiceStatus.PAID;
	events.push(
		paid
			? await internalAdapter.createEvent({
					type: EventsEnum.INVOICE_PAID,
					data: { invoice },
					object_type: "invoice",
					object_id: locked.after.id,
					api_version: writer.apiVersion,
					request_id: requestId,
					idempotency_key: generateEventIdempotencyKey(
						EventsEnum.INVOICE_PAID,
						locked.after.id,
					),
				})
			: await internalAdapter.createEvent({
					type: EventsEnum.INVOICE_UPDATED,
					data: {
						invoice,
						previous_attributes: {
							amount_paid: exactInteger(locked.before.amount_paid),
							amount_due: exactInteger(locked.before.amount_due),
							balance_applied: exactInteger(locked.before.balance_applied),
						},
					},
					object_type: "invoice",
					object_id: locked.after.id,
					api_version: writer.apiVersion,
					request_id: requestId,
					idempotency_key: generateEventIdempotencyKey(
						EventsEnum.INVOICE_UPDATED,
						locked.after.id,
					),
				}),
	);
	return {
		applied: locked.applied,
		invoice,
		transaction: locked.transaction,
		events,
		restored: paid
			? await restoreSubscriptionAfterPayment(internalAdapter, invoice, {
					apiVersion: writer.apiVersion,
					requestId: writer.requestId ?? "",
				})
			: null,
	};
};

export const applyBalanceToInvoice = async (
	internalAdapter: InternalAdapter,
	adapter: DBAdapter,
	input: {
		invoiceId: string;
		onPaymentInProgress: "throw" | "skip";
		idempotencyKey?: string;
		receiptAmount?: Money;
	},
	writer: CustomerBalanceWriter,
): Promise<CustomerBalanceApplication> =>
	runWithTransaction(
		adapter,
		async () => {
			const { invoice, customer } = await lockInvoiceForBalance(
				internalAdapter,
				adapter,
				input.invoiceId,
			);
			const locked = await applyToLockedInvoice(
				internalAdapter,
				adapter,
				customer,
				invoice,
				{
					onPaymentInProgress: input.onPaymentInProgress,
					idempotencyKey: input.idempotencyKey,
					receiptAmount: input.receiptAmount,
					settle: true,
				},
				writer,
			);
			return completeApplication(internalAdapter, locked, writer);
		},
		{ requireTransaction: true },
	);

export const applyBalanceToOpenInvoices = async (
	internalAdapter: InternalAdapter,
	adapter: DBAdapter,
	input: { customerId: string; subscriptionId?: string },
	writer: CustomerBalanceWriter,
): Promise<CustomerBalanceApplications> =>
	runWithTransaction(
		adapter,
		async () => {
			const { invoices, customer } = await lockOpenInvoicesForBalance(
				internalAdapter,
				adapter,
				input,
			);
			const applications: CustomerBalanceApplication[] = [];
			for (const invoice of invoices) {
				const locked = await applyToLockedInvoice(
					internalAdapter,
					adapter,
					customer,
					invoice,
					{ onPaymentInProgress: "skip", settle: true },
					writer,
				);
				if (locked.applied > 0) {
					applications.push(
						await completeApplication(internalAdapter, locked, writer),
					);
				}
			}
			return {
				applications,
				events: applications.flatMap((application) => application.events),
			};
		},
		{ requireTransaction: true },
	);

export const applyBalanceOnFinalize = async (
	internalAdapter: InternalAdapter,
	adapter: DBAdapter,
	input: { invoiceId: string },
	writer: CustomerBalanceWriter,
): Promise<FinalizationBalanceApplication | null> =>
	runWithTransaction(
		adapter,
		async () => {
			const ops = getAdapterOperations(adapter);
			const opened = await ops.findOne("invoices", [
				{ field: "id", value: input.invoiceId },
			]);
			if (!opened || exactInteger(opened.amount_due) <= 0) return null;
			const { invoice, customer } = await lockInvoiceForBalance(
				internalAdapter,
				adapter,
				opened.id,
			);
			const locked = await applyToLockedInvoice(
				internalAdapter,
				adapter,
				customer,
				invoice,
				{ onPaymentInProgress: "skip", settle: false },
				writer,
			);
			if (locked.applied === 0 || !locked.transaction || !locked.event) {
				return null;
			}
			const events: EventResponse[] = [
				locked.event,
				...locked.canceledIntentEvents,
			];
			if (exactInteger(locked.after.amount_due) > 0) {
				const updated = await internalAdapter.findInvoiceById(locked.after.id);
				if (!updated) {
					throw new Error(`Invoice ${locked.after.id} disappeared mid-update.`);
				}
				events.push(
					await internalAdapter.createEvent({
						type: EventsEnum.INVOICE_UPDATED,
						data: {
							invoice: updated,
							previous_attributes: {
								amount_paid: exactInteger(locked.before.amount_paid),
								amount_due: exactInteger(locked.before.amount_due),
								balance_applied: exactInteger(locked.before.balance_applied),
							},
						},
						object_type: "invoice",
						object_id: locked.after.id,
						api_version: writer.apiVersion,
						request_id: writer.requestId ?? undefined,
						idempotency_key: generateEventIdempotencyKey(
							EventsEnum.INVOICE_UPDATED,
							locked.after.id,
						),
					}),
				);
			}
			return {
				invoice: locked.after,
				transaction: locked.transaction,
				events,
			};
		},
		{ requireTransaction: true },
	);

const appliedVatForInvoice = async (
	ops: AdapterOperations,
	invoiceId: string,
): Promise<number> => {
	const where: Where[] = [
		{ field: "invoice_id", value: invoiceId },
		{ field: "type", value: "INVOICE_APPLIED" },
	];
	const count = await ops.count("customer_balance_transactions", where);
	if (count === 0) return 0;
	const applications = await ops.findMany(
		"customer_balance_transactions",
		where,
		{ limit: count },
	);
	const vat = await ops.sumBy("ledger_entries", "account", "amount", [
		{ field: "source_type", value: BALANCE_SOURCE_TYPE },
		{
			field: "source_id",
			value: applications.map((application) => application.id),
			operator: "in",
		},
		{ field: "account", value: LedgerAccount.VAT_PAYABLE },
		{ field: "direction", value: LedgerDirection.CREDIT },
	]);
	return vat.reduce(
		(total, group) => exactInteger(total + exactInteger(group.sum)),
		0,
	);
};

const bareAndPrefixed = (table: "payment_intents" | "refunds", ids: string[]) =>
	ids.flatMap((id) => [stripPrefix(id), addPrefix(table, stripPrefix(id))]);

const sumVat = async (
	ops: AdapterOperations,
	sourceType: string,
	sourceIds: string[],
	direction: LedgerDirection,
): Promise<number> => {
	if (sourceIds.length === 0) return 0;
	const vat = await ops.sumBy("ledger_entries", "account", "amount", [
		{ field: "source_type", value: sourceType },
		{ field: "source_id", value: sourceIds, operator: "in" },
		{ field: "account", value: LedgerAccount.VAT_PAYABLE },
		{ field: "direction", value: direction },
	]);
	return vat.reduce(
		(total, group) => exactInteger(total + exactInteger(group.sum)),
		0,
	);
};

const capturedPaymentsForInvoice = async (
	ops: AdapterOperations,
	invoiceId: string,
): Promise<{ refunded: number; tax: number; paymentIntentIds: string[] }> => {
	const intents = await ops.findAll("payment_intents", [
		{ field: "invoice_id", value: invoiceId },
		{ field: "status", value: PaymentIntentStatus.SUCCEEDED },
	]);
	if (intents.length === 0)
		return { refunded: 0, tax: 0, paymentIntentIds: [] };
	const refunds = await ops.findAll("refunds", [
		{
			field: "payment_intent_id",
			value: bareAndPrefixed(
				"payment_intents",
				intents.map((intent) => intent.id),
			),
			operator: "in",
		},
	]);
	if (
		refunds.some(
			(refund) =>
				refund.status === RefundStatus.PENDING ||
				refund.status === RefundStatus.PROCESSING,
		)
	) {
		throw new ApiError(
			`Invoice '${addPrefix("invoices", invoiceId)}' has a refund in progress; void it after the refund ends.`,
			"REFUND_IN_PROGRESS",
			409,
		);
	}
	const succeeded = refunds.filter(
		(refund) => refund.status === RefundStatus.SUCCEEDED,
	);
	const captured = await sumVat(
		ops,
		"payment_intent",
		bareAndPrefixed(
			"payment_intents",
			intents.map((intent) => intent.id),
		),
		LedgerDirection.CREDIT,
	);
	const refundedTax = await sumVat(
		ops,
		"refund",
		bareAndPrefixed(
			"refunds",
			succeeded.map((refund) => refund.id),
		),
		LedgerDirection.DEBIT,
	);
	return {
		refunded: succeeded.reduce(
			(total, refund) => exactInteger(total + exactInteger(refund.amount)),
			0,
		),
		tax: captured - refundedTax,
		paymentIntentIds: intents.map((intent) => stripPrefix(intent.id)),
	};
};

export const INVOICE_VOID_PAID_RETURNED_KEY = "invoice_void_paid_returned";

export const voidInvoicePaidReturnedToBalance = async (
	adapter: DBAdapter,
	invoiceId: string,
	paymentIntentId: string,
): Promise<boolean> => {
	const returned = await getAdapterOperations(adapter).findOne(
		"customer_balance_transactions",
		[
			{ field: "invoice_id", value: stripPrefix(invoiceId) },
			{
				field: "idempotency_key",
				value: `${INVOICE_VOID_PAID_RETURNED_KEY}:${stripPrefix(invoiceId)}:0`,
			},
		],
	);
	const parsed = z.string().safeParse(returned?.metadata?.payment_intent_ids);
	return (
		parsed.success &&
		parsed.data.split(",").includes(stripPrefix(paymentIntentId))
	);
};

export const returnAppliedBalance = async (
	internalAdapter: InternalAdapter,
	adapter: DBAdapter,
	input: { invoiceId: string },
	writer: CustomerBalanceWriter,
): Promise<{ events: EventResponse[] } | null> =>
	runWithTransaction(
		adapter,
		async () => {
			const ops = getAdapterOperations(adapter);
			const found = await ops.findOne("invoices", [
				{ field: "id", value: input.invoiceId },
			]);
			if (
				!found ||
				(exactInteger(found.balance_applied) <= 0 &&
					exactInteger(found.amount_paid) <= 0)
			) {
				return null;
			}
			const { invoice, customer } = await lockInvoiceForBalance(
				internalAdapter,
				adapter,
				found.id,
			);
			if (invoice.status !== InvoiceStatus.VOID) {
				throw new ApiError(
					`Invoice '${addPrefix("invoices", invoice.id)}' is ${invoice.status}; only a void invoice returns its applied balance.`,
					"INVALID_STATUS_TRANSITION",
					409,
				);
			}
			const events: EventResponse[] = [];
			const returnToBalance = async (
				total: number,
				totalTax: number,
				keyPrefix: string,
				description: string,
				metadata?: Metadata,
			) => {
				const chunks = Math.ceil(total / MAX_MOVEMENT);
				let taxSoFar = 0;
				for (let index = 0; index < chunks; index += 1) {
					const amount = Math.min(MAX_MOVEMENT, total - index * MAX_MOVEMENT);
					const tax =
						index === chunks - 1
							? totalTax - taxSoFar
							: Math.round((totalTax * amount) / total);
					taxSoFar += tax;
					const recorded = await recordMovement(
						internalAdapter,
						adapter,
						customer,
						{
							type: "INVOICE_VOID_RETURNED",
							amount,
							currency: invoice.currency,
							invoiceId: invoice.id,
							idempotencyKey: `${keyPrefix}:${invoice.id}:${index}`,
							description,
							metadata,
						},
						({ id, currency }) =>
							withDeferredFirst(
								adapter,
								{ invoiceId: invoice.id },
								balanceReturnedPosting({
									amount,
									currency,
									tax,
									vatInvoice: { vatBasis: parseVatBasis(invoice.vat_basis) },
									sourceId: id,
								}),
							),
						writer,
					);
					if (recorded.event) events.push(recorded.event);
				}
			};
			const invoiceVatBasis = parseVatBasis(invoice.vat_basis);
			const applied = exactInteger(invoice.balance_applied);
			if (applied > 0) {
				await returnToBalance(
					applied,
					invoiceVatBasis === "accrual"
						? 0
						: await appliedVatForInvoice(ops, invoice.id),
					"invoice_void_returned",
					`Returned from void invoice ${invoice.number}`,
				);
			}
			if (exactInteger(invoice.amount_paid) - applied > 0) {
				const captured = await capturedPaymentsForInvoice(ops, invoice.id);
				const paid =
					exactInteger(invoice.amount_paid) - applied - captured.refunded;
				if (paid > 0) {
					await returnToBalance(
						paid,
						invoiceVatBasis === "accrual"
							? 0
							: Math.max(0, Math.min(captured.tax, paid)),
						INVOICE_VOID_PAID_RETURNED_KEY,
						`Paid on void invoice ${invoice.number}`,
						{ payment_intent_ids: captured.paymentIntentIds.join(",") },
					);
				}
			}
			return { events };
		},
		{ requireTransaction: true },
	);

export const runCustomerBalanceEffects = async (
	context: PaymentContext & { requestId?: string },
	result: CustomerBalanceEffectsInput,
): Promise<void> => {
	const events =
		"events" in result ? result.events : result.event ? [result.event] : [];
	for (const event of events) {
		await runPostCommitEffects({ context }, { event, scope: event.type });
	}
	if ("applications" in result && result.applications) {
		for (const application of result.applications) {
			await runSubscriptionRestoredEffects(context, application.restored);
		}
	}
};

export const findCustomerBalanceTransaction = async (
	_internalAdapter: InternalAdapter,
	adapter: DBAdapter,
	id: string,
): Promise<CustomerBalanceTransactionResponse | null> => {
	const row = await getAdapterOperations(adapter).findOne(
		"customer_balance_transactions",
		[{ field: "id", value: id }],
	);
	return row ? customerBalanceTransactionResponse(row) : null;
};

export const listCustomerBalanceTransactions = async (
	_internalAdapter: InternalAdapter,
	adapter: DBAdapter,
	input: {
		customerId: string;
		limit?: number;
		starting_after?: string;
		ending_before?: string;
	},
): Promise<CustomerBalanceTransactionListResponse> => {
	const ops = getAdapterOperations(adapter);
	const { rows, hasMore } = await createCursorPager(ops)(
		"customer_balance_transactions",
		[{ field: "customer_id", value: input.customerId }],
		{
			limit: input.limit,
			startingAfter: input.starting_after,
			endingBefore: input.ending_before,
		},
	);
	return {
		object: "list",
		data: rows.map(customerBalanceTransactionResponse),
		has_more: hasMore,
		url: `/customers/${addPrefix("customers", input.customerId)}/balance_transactions`,
	};
};
