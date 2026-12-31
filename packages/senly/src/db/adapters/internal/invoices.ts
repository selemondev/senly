import { type CollectionMethod, InvoiceStatus } from "@senly/shared";

import { requireDatabaseTransaction, runWithTransaction } from "@/core/context";
import { now, realClock } from "@/core/context/clock";
import {
	applyBalanceOnFinalize,
	type CustomerBalanceWriter,
	type InvoiceFinalizationBalance,
	returnAppliedBalance,
} from "@/core/customer-balance";
import {
	DEFAULT_DUE_DAYS,
	MS_PER_DAY,
} from "@/core/db/adapters/internal/adapter-constants";
import type { AdapterContext } from "@/core/db/adapters/internal/adapter-context";
import {
	addDaysToDate,
	createTimestampPair,
	invoiceIssuedAt,
} from "@/core/db/adapters/internal/adapter-shared";
import {
	COLLECTIBLE_INVOICE_STATUSES,
	FINALIZABLE_INVOICE_STATUSES,
	FINALIZED_SETTLEABLE_INVOICE_STATUSES,
	VOIDABLE_INVOICE_STATUSES,
} from "@/core/db/adapters/internal/adapter-statuses";
import { lineDiscountAmounts } from "@/core/db/adapters/internal/billing-thresholds";
import { latestAttemptsOf } from "@/core/db/adapters/internal/payment-attempts";
import {
	buildInvoiceResponsesWithLines,
	buildInvoiceResponseWithLines,
	paymentIntentResponse,
} from "@/core/db/adapters/internal/responses/billing";
import {
	hydrateReporting,
	hydrateReportingMap,
} from "@/core/db/adapters/internal/responses/reporting";
import { getAdapterOperations } from "@/core/db/hooks";
import { addPrefix } from "@/core/db/utils";
import { normalizeInvoiceNumber } from "@/core/invoices/invoice-number";
import type { PartialPaymentsSetting } from "@/core/invoices/partial-payments";
import { postInvoiceFinalized, postInvoiceVoided } from "@/core/ledger/accrual";
import { parseVatBasis } from "@/core/ledger/tax-allocation";
import type { InternalAdapter } from "@/core/types/context";
import type { Where } from "@/core/types/db/adapter";
import type { DbInvoice, DbInvoiceInsert } from "@/core/types/db/schema/db";
import { generatePublicToken } from "@/core/utils/checkout-links";
import { exactInteger } from "@/core/utils/exact-integer";
import { type Metadata } from "@/core/utils/metadata";
import { DEFAULT_VERSION } from "@/core/utils/version";

import { matchAny } from "./pagination";

type InvoicesMethodKeys =
	| "createInvoice"
	| "findInvoiceById"
	| "findInvoiceBillingTimeZone"
	| "findInvoiceByNumber"
	| "findInvoicePaymentToken"
	| "findInvoicePaymentTokens"
	| "findInvoiceByPaymentToken"
	| "updateInvoice"
	| "updateDraftInvoice"
	| "listInvoices"
	| "sumPayableInvoices"
	| "findInvoicesDue"
	| "findInvoicesDueForAutoFinalize"
	| "lockInvoice"
	| "lockInvoiceWithOwners"
	| "lockDraftInvoiceLineCount"
	| "finalizeInvoice"
	| "payInvoiceIfCurrent"
	| "voidInvoice"
	| "returnAppliedInvoiceBalance"
	| "markUncollectible"
	| "stopOpenInvoiceAutoAdvance"
	| "ensureInvoicePaymentToken"
	| "findPaymentIntentsByInvoice";

export const createInvoicesMethods = (
	ctx: AdapterContext,
): Pick<InternalAdapter, InvoicesMethodKeys> => {
	const {
		adapter,
		afterSweepCursor,
		count,
		create,
		cursorPage,
		discountAppliedOnLiveInvoice,
		findAll,
		findMany,
		findOne,
		internalAdapter,
		invoiceNumbers,
		lockCustomer,
		lockInvoice,
		lockSubscription,
		reconcilePendingProrationAfterVoid,
		removeMany,
		restoreMeterCreditsForInvoice,
		roundInvoiceToPaymentStep,
		sweepPageSize,
		update,
		vatBasis,
		withoutPausedSubscriptions,
		writeInvoiceFields,
	} = ctx;
	const runningMode = ctx.options.runningPaymentMode;

	const hydrateInvoice = async (row: DbInvoice) =>
		buildInvoiceResponseWithLines(
			row,
			findMany,
			ctx.options,
			await hydrateReporting(adapter, "invoice", row.id),
		);

	const hydrateInvoices = async (rows: readonly DbInvoice[]) =>
		buildInvoiceResponsesWithLines(
			rows,
			findMany,
			ctx.options,
			await hydrateReportingMap(
				adapter,
				"invoice",
				rows.map((row) => row.id),
			),
		);

	return {
		createInvoice: async (invoice) => {
			const { days_until_due, ...rest } = invoice;
			const timestamps = createTimestampPair();
			const dueDate =
				days_until_due !== undefined && days_until_due !== null
					? addDaysToDate(now(), days_until_due)
					: undefined;
			const customer = await findOne("customers", [
				{ field: "id", value: invoice.customer_id },
			]);
			// SAFETY: invoice creation schema validates collection_method against CollectionMethod.
			const collectionMethod = invoice.collection_method as CollectionMethod;
			const createData: DbInvoiceInsert = {
				...rest,
				test_clock_id: customer?.test_clock_id ?? null,
				collection_method: collectionMethod,
				metadata: invoice.metadata ?? {},
				...timestamps,
			};
			if (customer) {
				createData.customer_name =
					`${customer.first_name} ${customer.last_name ?? ""}`.trim();
				createData.customer_email = customer.email;
				createData.customer_phone = customer.phone_number;
			}
			if (dueDate) {
				createData.due_date = dueDate;
			}
			const result = await create("invoices", createData);
			return buildInvoiceResponseWithLines(result, findMany, ctx.options);
		},

		findInvoiceById: async (invoiceId) => {
			const result = await findOne("invoices", [
				{ field: "id", value: invoiceId },
			]);
			if (!result) return null;
			return hydrateInvoice(result);
		},

		findInvoiceBillingTimeZone: async (invoiceId) => {
			const invoice = await findOne("invoices", [
				{ field: "id", value: invoiceId },
			]);
			if (!invoice) return null;
			if (invoice.subscription_id) {
				const subscription = await findOne("subscriptions", [
					{ field: "id", value: invoice.subscription_id },
				]);
				if (subscription) return subscription.billing_time_zone;
			}
			const customer = await findOne("customers", [
				{ field: "id", value: invoice.customer_id },
			]);
			return customer?.time_zone ?? null;
		},

		findInvoiceByNumber: async (number) => {
			const result = await findOne("invoices", [
				{ field: "number", value: normalizeInvoiceNumber(number) },
			]);
			if (!result) return null;
			return hydrateInvoice(result);
		},

		findInvoicePaymentToken: async (invoiceId) => {
			const result = await findOne("invoices", [
				{ field: "id", value: invoiceId },
			]);
			return result?.payment_token ?? null;
		},

		findInvoicePaymentTokens: async (invoiceIds) => {
			if (invoiceIds.length === 0) return new Map();
			const rows = await findMany(
				"invoices",
				[{ field: "id", value: invoiceIds, operator: "in" }],
				{ limit: invoiceIds.length, select: ["id", "payment_token"] },
			);
			return new Map(
				rows.flatMap((row) =>
					row.payment_token
						? [[addPrefix("invoices", row.id), row.payment_token] as const]
						: [],
				),
			);
		},

		findInvoiceByPaymentToken: async (token) => {
			const result = await findOne("invoices", [
				{ field: "payment_token", value: token },
			]);
			if (!result) return null;
			return hydrateInvoice(result);
		},

		updateInvoice: async (
			invoiceId: string,
			data: {
				description?: string;
				collection_method?: string;
				days_until_due?: number;
				auto_advance?: boolean;
				metadata?: Metadata;
				payment_method_id?: string;
				payment_intent_id?: string;
				partial_payments?: PartialPaymentsSetting | null;
			},
		) => {
			const result = await writeInvoiceFields(invoiceId, data, []);
			if (!result) throw new Error(`Invoice ${invoiceId} not found`);
			return hydrateInvoice(result);
		},

		updateDraftInvoice: async (
			invoiceId: string,
			data: {
				description?: string;
				collection_method?: string;
				days_until_due?: number;
				auto_advance?: boolean;
				partial_payments?: PartialPaymentsSetting | null;
				metadata?: Metadata;
			},
		) => {
			const result = await writeInvoiceFields(invoiceId, data, [
				{ field: "status", value: InvoiceStatus.DRAFT },
			]);
			return result ? hydrateInvoice(result) : null;
		},

		listInvoices: async (limit, startingAfter, endingBefore, where, order) => {
			const filters: Where[] = [];

			if (where?.customer_id)
				filters.push({ field: "customer_id", value: where.customer_id });
			if (where?.subscription_id)
				filters.push({
					field: "subscription_id",
					value: where.subscription_id,
				});
			filters.push(...matchAny("status", where?.status));
			const { rows: results, hasMore } = await cursorPage("invoices", filters, {
				limit,
				startingAfter,
				endingBefore,
				order,
			});

			return {
				object: "list" as const,
				data: await hydrateInvoices(results),
				has_more: hasMore,
			};
		},

		sumPayableInvoices: async (customerId) => {
			const ops = getAdapterOperations(adapter);
			const payable: Where[] = [
				{ field: "customer_id", value: customerId },
				{ field: "status", value: InvoiceStatus.OPEN },
				{ field: "amount_due", value: 0, operator: "gt" },
			];
			const counts = await ops.countBy("invoices", "currency", payable);
			if (counts.length === 0) return { count: 0, amountsDue: {} };
			const sums = await ops.sumBy(
				"invoices",
				"currency",
				"amount_due",
				payable,
			);
			const [newest] = await findMany("invoices", payable, {
				limit: 1,
				sortBy: { field: "id", direction: "desc" },
			});
			const sumOf = new Map(
				sums.map((group) => [String(group.key), group.sum]),
			);
			const others = [...sumOf.keys()]
				.filter((currency) => currency !== newest?.currency)
				.sort();
			const currencies = newest ? [newest.currency, ...others] : others;
			return {
				count: counts.reduce((total, group) => total + group.count, 0),
				amountsDue: Object.fromEntries(
					currencies.map((currency) => [currency, sumOf.get(currency) ?? 0]),
				),
			};
		},

		findInvoicesDue: async (before) => {
			const results = await findAll("invoices", [
				{ field: "due_date", value: before, operator: "lte" },
				{ field: "status", value: "OPEN" },
			]);
			return hydrateInvoices(results);
		},

		findInvoicesDueForAutoFinalize: async (before, page) => {
			const limit = sweepPageSize(page);
			const due: DbInvoice[] = [];
			let after = page?.after;
			while (due.length < limit) {
				const rows = await findMany(
					"invoices",
					[
						{ field: "status", value: InvoiceStatus.DRAFT },
						{ field: "auto_advance", value: true },
						{ field: "test_clock_id", value: null },
						...afterSweepCursor(after),
						{
							field: "next_payment_attempt",
							value: before,
							operator: "lte",
							connector: "OR",
						},
						{
							field: "period_end",
							value: before,
							operator: "lte",
							connector: "OR",
						},
					],
					{ limit, sortBy: { field: "id", direction: "asc" } },
				);
				due.push(...(await withoutPausedSubscriptions(rows)));
				const last = rows.at(-1);
				if (rows.length < limit || !last) break;
				after = last.id;
			}

			return hydrateInvoices(due.slice(0, limit));
		},

		lockInvoice,

		lockInvoiceWithOwners: async (invoiceId: string) => {
			const invoice = await findOne("invoices", [
				{ field: "id", value: invoiceId },
			]);
			if (!invoice) return;
			if (invoice.subscription_id) {
				await lockSubscription(invoice.subscription_id);
			}
			await lockCustomer(invoice.customer_id);
			await lockInvoice(invoice.id);
		},

		lockDraftInvoiceLineCount: async (invoiceId: string) => {
			await internalAdapter.lockInvoiceWithOwners(invoiceId);
			const locked = await update(
				"invoices",
				[
					{ field: "id", value: invoiceId },
					{ field: "status", value: InvoiceStatus.DRAFT },
				],
				{ updated_at: realClock.now() },
			);
			if (!locked) return null;
			return count("invoice_line_items", [
				{ field: "invoice_id", value: invoiceId },
			]);
		},

		finalizeInvoice: async (
			invoiceId: string,
			data?: { auto_advance?: boolean },
			options?: {
				requireAutoAdvance?: boolean;
				balance?: InvoiceFinalizationBalance;
			},
		) => {
			const invoice = await findOne("invoices", [
				{ field: "id", value: invoiceId },
			]);
			if (!invoice) return null;

			const finalizedAt = now();
			const existingDueDate = invoice.due_date
				? new Date(invoice.due_date)
				: null;
			let dueDate: Date | undefined;
			if (
				existingDueDate &&
				existingDueDate.getTime() <= finalizedAt.getTime()
			) {
				const issuedAt = invoiceIssuedAt(invoice);
				const intervalMs = issuedAt
					? Math.max(existingDueDate.getTime() - issuedAt.getTime(), 0)
					: 0;
				dueDate = new Date(
					finalizedAt.getTime() +
						(intervalMs > 0 ? intervalMs : DEFAULT_DUE_DAYS * MS_PER_DAY),
				);
			}
			const paymentToken = !invoice.payment_token
				? generatePublicToken("pay")
				: undefined;

			return runWithTransaction(
				adapter,
				async () => {
					await internalAdapter.lockInvoiceWithOwners(invoiceId);
					const draft = await update(
						"invoices",
						[
							{ field: "id", value: invoiceId },
							{
								field: "status",
								value: FINALIZABLE_INVOICE_STATUSES,
								operator: "in",
							},
							...(options?.requireAutoAdvance
								? [{ field: "auto_advance", value: true }]
								: []),
						],
						{ updated_at: realClock.now() },
					);
					if (!draft) return null;
					const openPatch: Partial<DbInvoiceInsert> = {
						status: InvoiceStatus.OPEN,
						number: await invoiceNumbers.allocate(),
						finalized_at: finalizedAt,
						vat_basis: vatBasis,
					};
					if (dueDate) {
						openPatch.due_date = dueDate;
					}
					if (data?.auto_advance !== undefined) {
						openPatch.auto_advance = data.auto_advance;
					}
					if (paymentToken) {
						openPatch.payment_token = paymentToken;
					}
					const opened = await update(
						"invoices",
						[
							{ field: "id", value: invoiceId },
							{
								field: "status",
								value: FINALIZABLE_INVOICE_STATUSES,
								operator: "in",
							},
						],
						openPatch,
					);
					if (!opened) return null;
					const application = await applyBalanceOnFinalize(
						internalAdapter,
						adapter,
						{ invoiceId: opened.id },
						options?.balance ?? { apiVersion: DEFAULT_VERSION },
					);
					if (application) options?.balance?.events.push(...application.events);
					let result = application?.invoice ?? opened;
					if (result.due_date === null) {
						result = (await roundInvoiceToPaymentStep(invoiceId)) ?? result;
					}
					await postInvoiceFinalized(
						adapter,
						{
							id: result.id,
							currency: result.currency,
							subscription_id: result.subscription_id ?? null,
							tax: exactInteger(result.tax),
							vat_basis: parseVatBasis(result.vat_basis),
						},
						finalizedAt,
					);
					if (result.amount_due > 0) {
						return hydrateInvoice(result);
					}
					const settled = await update(
						"invoices",
						[
							{ field: "id", value: invoiceId },
							{
								field: "status",
								value: FINALIZED_SETTLEABLE_INVOICE_STATUSES,
								operator: "in",
							},
						],
						{
							status: InvoiceStatus.PAID,
							amount_paid: result.total - result.amount_credited,
							amount_due: 0,
							paid_at: finalizedAt,
						},
					);
					return hydrateInvoice(settled ?? result);
				},
				{ requireTransaction: true },
			);
		},

		payInvoiceIfCurrent: async (
			invoiceId: string,
			currentStatuses: InvoiceStatus[],
			data: {
				amount_paid: number;
				payment_method_id?: string;
				payment_intent_id?: string;
				paid_at?: number;
			},
		) => {
			const invoice = await update(
				"invoices",
				[
					{ field: "id", value: invoiceId },
					{ field: "status", value: currentStatuses, operator: "in" },
				],
				{ updated_at: realClock.now() },
			);
			if (!invoice) return null;

			const payable = invoice.total - invoice.amount_credited;
			const amountPaid = Math.min(
				payable,
				invoice.amount_paid + data.amount_paid,
			);
			const amountDue = payable - amountPaid;
			const result = await update(
				"invoices",
				[
					{ field: "id", value: invoiceId },
					{ field: "status", value: currentStatuses, operator: "in" },
				],
				{
					...(amountDue === 0 && {
						status: InvoiceStatus.PAID,
						paid_at: data.paid_at ? new Date(data.paid_at * 1000) : now(),
					}),
					amount_paid: amountPaid,
					amount_due: amountDue,
					payment_method_id: data.payment_method_id,
					payment_intent_id:
						data.payment_intent_id ?? invoice.payment_intent_id,
				},
			);
			if (!result) return null;
			return {
				invoice: await hydrateInvoice(result),
				unapplied:
					data.amount_paid - Math.max(0, amountPaid - invoice.amount_paid),
			};
		},

		voidInvoice: async (invoiceId: string) =>
			runWithTransaction(
				adapter,
				async () => {
					await internalAdapter.lockInvoiceWithOwners(invoiceId);
					const result = await update(
						"invoices",
						[
							{ field: "id", value: invoiceId },
							{
								field: "status",
								value: VOIDABLE_INVOICE_STATUSES,
								operator: "in",
							},
						],
						{
							status: InvoiceStatus.VOID,
							voided_at: now(),
						},
					);
					if (!result) return null;
					await postInvoiceVoided(adapter, {
						id: result.id,
						currency: result.currency,
						vat_basis: parseVatBasis(result.vat_basis),
					});
					const voidedLines = await findAll("invoice_line_items", [
						{ field: "invoice_id", value: result.id },
					]);
					const heldRedemptions = await findAll("discount_redemptions", [
						{ field: "customer_id", value: result.customer_id },
						{ field: "invoice_id", value: result.id },
					]);
					const discountIds = new Set(
						[...voidedLines, ...heldRedemptions].flatMap((row) =>
							row.discount_id ? [row.discount_id] : [],
						),
					);
					for (const line of voidedLines) {
						for (const entry of lineDiscountAmounts(line)) {
							discountIds.add(entry.discount_id);
						}
					}
					for (const discountId of discountIds) {
						if (!result.subscription_id) {
							await removeMany("discount_redemptions", [
								{ field: "discount_id", value: discountId },
								{ field: "customer_id", value: result.customer_id },
								{ field: "invoice_id", value: result.id },
							]);
							continue;
						}
						if (
							await discountAppliedOnLiveInvoice(
								result.subscription_id,
								discountId,
							)
						) {
							continue;
						}
						await removeMany("discount_redemptions", [
							{ field: "discount_id", value: discountId },
							{ field: "customer_id", value: result.customer_id },
							{ field: "subscription_id", value: result.subscription_id },
						]);
					}
					await restoreMeterCreditsForInvoice(result.id);
					await reconcilePendingProrationAfterVoid(result);
					return hydrateInvoice(result);
				},
				{ requireTransaction: true },
			),

		returnAppliedInvoiceBalance: (
			invoiceId: string,
			writer: CustomerBalanceWriter,
		) => returnAppliedBalance(internalAdapter, adapter, { invoiceId }, writer),

		markUncollectible: async (invoiceId: string) => {
			await requireDatabaseTransaction(adapter);
			await internalAdapter.lockInvoiceWithOwners(invoiceId);
			const result = await update(
				"invoices",
				[
					{ field: "id", value: invoiceId },
					{
						field: "status",
						value: COLLECTIBLE_INVOICE_STATUSES,
						operator: "in",
					},
				],
				{
					status: InvoiceStatus.UNCOLLECTIBLE,
					marked_uncollectible_at: now(),
				},
			);
			if (!result) return null;
			await reconcilePendingProrationAfterVoid(result);
			return hydrateInvoice(result);
		},

		stopOpenInvoiceAutoAdvance: async (invoiceId: string) => {
			const result = await update(
				"invoices",
				[
					{ field: "id", value: invoiceId },
					{ field: "status", value: InvoiceStatus.OPEN },
					{ field: "auto_advance", value: true },
				],
				{ auto_advance: false },
			);
			if (!result) return null;
			return hydrateInvoice(result);
		},

		ensureInvoicePaymentToken: async (invoiceId: string) => {
			await update(
				"invoices",
				[
					{ field: "id", value: invoiceId },
					{ field: "payment_token", value: null },
				],
				{ payment_token: generatePublicToken("pay") },
			);
			const result = await findOne("invoices", [
				{ field: "id", value: invoiceId },
			]);
			return result?.payment_token ?? null;
		},

		findPaymentIntentsByInvoice: async (invoiceId) => {
			const results = await findAll("payment_intents", [
				{ field: "invoice_id", value: invoiceId },
			]);
			const [latest, reportingMap] = await Promise.all([
				latestAttemptsOf(findMany, results),
				hydrateReportingMap(
					adapter,
					"payment_intent",
					results.map((row) => row.id),
				),
			]);
			return results.map((row) =>
				paymentIntentResponse(
					row,
					latest.get(addPrefix("payment_intents", row.id)),
					runningMode,
					reportingMap.get(row.id) ?? null,
					ctx.options.paymentErrorRegistry?.(),
				),
			);
		},
	};
};
