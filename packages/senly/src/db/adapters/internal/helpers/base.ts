import { ApiError } from "@senly/errors";
import {
	InvoiceStatus,
	SubscriptionStatus,
	WebHookStatus,
} from "@senly/shared";

import { currentClock, realClock } from "@/core/context/clock";
import { ENDPOINT_INACTIVE_SOURCES } from "@/core/db/adapters/internal/adapter-statuses";
import { createBillingThresholds } from "@/core/db/adapters/internal/billing-thresholds";
import { createLicenseKeyVault } from "@/core/db/adapters/internal/license-keys";
import {
	createCursorPager,
	createKeysetPager,
} from "@/core/db/adapters/internal/pagination";
import { licenseKeyResponse } from "@/core/db/adapters/internal/responses/benefits";
import { isStorableLineItemId } from "@/core/db/adapters/internal/responses/billing";
import { getAdapterOperations } from "@/core/db/hooks";
import { addPrefix, stripPrefix } from "@/core/db/utils";
import {
	type DiscountStackingConfig,
	resolveDiscountStacking,
} from "@/core/discounts/stack";
import {
	CREDIT_NOTE_NUMBER_PREFIX,
	createInvoiceNumberAllocator,
} from "@/core/invoices/invoice-number";
import type { LineTaxCalculator, VatBasis } from "@/core/ledger/tax-allocation";
import type { ProviderTiming } from "@/core/payments/contract";
import { defaultAmountStep } from "@/core/payments/money-scale";
import type {
	AmountRules,
	ProviderAmountRules,
} from "@/core/payments/payment-method-router";
import type { PaymentErrorRegistry } from "@/core/payments/provider-errors";
import type { ProviderRegistry } from "@/core/payments/provider-registry";
import type { EventResponse } from "@/core/schemas";
import { resolveBillingTimeZone } from "@/core/subscriptions/zoned-time";
import type { InternalAdapter, SweepPage } from "@/core/types/context";
import type { DBAdapter, Where } from "@/core/types/db/adapter";
import type {
	DbInvoice,
	DbInvoiceLineItem,
	DbPrice,
} from "@/core/types/db/schema/db";
import type { SenlyOptions } from "@/core/types/init";

export type InternalAdapterOptions = {
	apiVersion?: string;
	invoiceNumberPrefix?: string;
	allowSharedMeterSubscriptions?: boolean;
	defaultBillingTimeZone?: string;
	finalizationGraceMs?: number;
	calculateLineTax?: LineTaxCalculator | undefined;
	instanceSecret?: string | undefined;
	discountStacking?: DiscountStackingConfig | undefined;
	runningPaymentMode?: () => "live" | "test" | "none";
	amountRules?: (currency: string) => AmountRules;
	amountRulesForProvider?: (
		provider: string,
		currency: string,
	) => ProviderAmountRules | null;
	runningNetworkAccount?: (provider: string, network: string) => string | null;
	promptTiming?: (
		provider: string,
		testClockId: string | null,
	) => Pick<
		ProviderTiming,
		"promptExpiresAfterMs" | "promptWatchAfterMs"
	> | null;
	vatBasis?: VatBasis;
	paymentErrorRegistry?: () => PaymentErrorRegistry;
	paymentRegistry?: () => Pick<
		ProviderRegistry,
		"timing" | "router" | "configured" | "catalog"
	>;
	prepareRefund?: (input: {
		intentId: string;
		provider: string;
		amount: number;
	}) => Promise<{ reference: string; configured_refund: string } | undefined>;
	onInternalEventCreated?: (event: EventResponse) => Promise<void>;
};

export const createBaseHelpers = (
	adapter: DBAdapter<SenlyOptions>,
	options: InternalAdapterOptions,
	internalAdapter: InternalAdapter,
) => {
	const amountRules =
		options.amountRules ??
		((currency: string): AmountRules => ({
			step: defaultAmountStep(currency),
		}));

	const amountRulesForProvider =
		options.amountRulesForProvider ??
		((_provider: string, _currency: string): ProviderAmountRules | null =>
			null);

	const defaultBillingTimeZone = resolveBillingTimeZone({
		defaultTimeZone: options.defaultBillingTimeZone,
	});

	const finalizationGraceMs = options.finalizationGraceMs ?? 0;

	const vatBasis: VatBasis = options.vatBasis ?? "cash";

	const discountStacking =
		options.discountStacking ?? resolveDiscountStacking({});

	const {
		create,
		update,
		count,
		countBy,
		findMany,
		findAll,
		remove,
		updateMany,
		updateEach,
		removeMany,
		findOne,
		increment,
	} = getAdapterOperations(adapter, options.paymentRegistry);

	const cursorPage = createCursorPager({ findMany, findOne });

	const licenseKeys = createLicenseKeyVault({
		ops: { findOne, findMany, update },
		secret: options.instanceSecret,
		respond: licenseKeyResponse,
	});

	const keysetPage = createKeysetPager({ findMany, findOne });

	const rollupOps = { create, findAll, findMany, update, removeMany };

	const billingThresholds = createBillingThresholds({ findMany, findOne });

	const invoiceNumbers = createInvoiceNumberAllocator(
		{ create, findOne, increment },
		options.invoiceNumberPrefix,
	);

	const creditNoteNumbers = createInvoiceNumberAllocator(
		{ create, findOne, increment },
		CREDIT_NOTE_NUMBER_PREFIX,
		"credit_notes",
	);

	const failQueuedDeliveries = (endpointId: string, error: string) =>
		updateMany(
			"webhook_deliveries",
			[
				{ field: "endpoint_id", value: endpointId },
				{
					field: "status",
					value: ENDPOINT_INACTIVE_SOURCES,
					operator: "in",
				},
			],
			{ status: WebHookStatus.FAILED, error, next_retry_at: null },
		);

	const customerTestClockId = async (customerId: string) =>
		(await findOne("customers", [{ field: "id", value: customerId }]))
			?.test_clock_id ?? null;

	const SWEEP_PAGE_DEFAULT_LIMIT = 100;

	const afterSweepCursor = (after: string | undefined): Where[] =>
		after ? [{ field: "id", value: after, operator: "gt" }] : [];

	const sweepPageSize = (page: SweepPage | undefined) =>
		page?.limit ?? SWEEP_PAGE_DEFAULT_LIMIT;

	const pricesById = async (ids: string[]): Promise<Map<string, DbPrice>> => {
		const unique = [...new Set(ids)];
		if (unique.length === 0) return new Map();
		const prices = await findMany(
			"prices",
			[{ field: "id", value: unique, operator: "in" }],
			{ limit: unique.length },
		);
		return new Map(prices.map((price) => [price.id, price]));
	};

	const customerNow = async (testClockId: string | null): Promise<Date> => {
		const clock = currentClock();
		const clockId =
			clock.testClockId === null ? null : stripPrefix(clock.testClockId);
		if (clockId === testClockId) return clock.now();
		if (testClockId === null) return realClock.now();
		const testClock = await findOne("test_clocks", [
			{ field: "id", value: testClockId },
		]);
		return testClock?.frozen_time ?? realClock.now();
	};

	const INVOICE_LINE_BATCH = 100;

	const lockSubscription = async (
		subscriptionId: string,
	): Promise<SubscriptionStatus | null> => {
		const subscription = await update(
			"subscriptions",
			[{ field: "id", value: subscriptionId }],
			{ updated_at: realClock.now() },
		);
		if (!subscription) return null;
		// SAFETY: subscriptions.status is constrained to SubscriptionStatus enum values.
		return subscription.status as SubscriptionStatus;
	};

	const lockModifiableSubscription = async (subscriptionId: string) => {
		const status = await lockSubscription(subscriptionId);
		if (!status) throw new Error(`Subscription ${subscriptionId} not found`);
		if (
			status !== SubscriptionStatus.ACTIVE &&
			status !== SubscriptionStatus.TRIALING &&
			status !== SubscriptionStatus.PAST_DUE
		) {
			throw new ApiError(
				`Subscription '${addPrefix("subscriptions", subscriptionId)}' is '${status}' and cannot be modified`,
				"SUBSCRIPTION_NOT_ACTIVE",
				409,
				{ status },
			);
		}
	};

	const lockCustomer = async (customerId: string): Promise<void> => {
		await update("customers", [{ field: "id", value: customerId }], {
			updated_at: realClock.now(),
		});
	};

	const lockInvoice = async (invoiceId: string): Promise<void> => {
		await update("invoices", [{ field: "id", value: invoiceId }], {
			updated_at: realClock.now(),
		});
	};

	const lockDraftInvoice = async (invoiceId: string): Promise<DbInvoice> => {
		await lockInvoice(invoiceId);
		const invoice = await findOne("invoices", [
			{ field: "id", value: invoiceId },
		]);
		if (!invoice) {
			throw new ApiError(
				`No invoice found with id: '${addPrefix("invoices", invoiceId)}'`,
				"INVOICE_NOT_FOUND",
				404,
			);
		}
		if (invoice.status !== InvoiceStatus.DRAFT) {
			throw new ApiError(
				`Invoice '${addPrefix("invoices", invoiceId)}' is '${invoice.status}' and can only be changed in DRAFT status`,
				"INVOICE_NOT_DRAFT",
				409,
				{ status: invoice.status },
			);
		}
		return invoice;
	};

	const lockInvoiceLine = async (
		itemId: string,
	): Promise<{ invoice: DbInvoice; line: DbInvoiceLineItem }> => {
		if (!isStorableLineItemId(itemId)) {
			throw new Error(`Invoice line item ${itemId} not found`);
		}
		const where: Where[] = [{ field: "id", value: itemId }];
		const unlocked = await findOne("invoice_line_items", where);
		if (!unlocked) throw new Error(`Invoice line item ${itemId} not found`);
		const invoice = await lockDraftInvoice(unlocked.invoice_id);
		const line = await findOne("invoice_line_items", where);
		if (!line) throw new Error(`Invoice line item ${itemId} not found`);
		return { invoice, line };
	};

	return {
		INVOICE_LINE_BATCH,
		adapter,
		afterSweepCursor,
		amountRules,
		amountRulesForProvider,
		billingThresholds,
		count,
		countBy,
		create,
		creditNoteNumbers,
		cursorPage,
		customerNow,
		customerTestClockId,
		defaultBillingTimeZone,
		discountStacking,
		failQueuedDeliveries,
		finalizationGraceMs,
		findAll,
		findMany,
		findOne,
		increment,
		internalAdapter,
		invoiceNumbers,
		keysetPage,
		licenseKeys,
		lockCustomer,
		lockDraftInvoice,
		lockInvoice,
		lockInvoiceLine,
		lockModifiableSubscription,
		lockSubscription,
		options,
		pricesById,
		remove,
		removeMany,
		rollupOps,
		sweepPageSize,
		update,
		updateMany,
		updateEach,
		vatBasis,
	};
};

export type BaseHelpers = ReturnType<typeof createBaseHelpers>;
