import type * as z from "zod";

import {
	benefitGrantListQuerySchema,
	phoneNetworks,
	benefitListQuerySchema,
	checkoutSessionListQuerySchema,
	creditNoteListQuerySchema,
	customerBalanceTransactionListQuerySchema,
	customerListQuerySchema,
	decodeCustomerBalanceTransactionListQuery,
	decodeCreditNoteListQuery,
	decodeBenefitGrantListQuery,
	decodeBenefitListQuery,
	decodeCheckoutSessionListQuery,
	decodeCustomerListQuery,
	decodeDeliveryListQuery,
	decodeDiscountListQuery,
	decodeEventListQuery,
	decodeMeterListQuery,
	decodeListTotalQuery,
	decodeFacetQuery,
	facetQuerySchema,
	decodeMeterUsageQuery,
	decodePaymentIntentListQuery,
	decodePaymentLinkListQuery,
	decodePaymentMethodListQuery,
	decodePayoutListQuery,
	decodeX402PaymentListQuery,
	decodePriceListQuery,
	decodeProductListQuery,
	decodeCorrelationSearchQuery,
	decodeReceiptListQuery,
	decodeTransactionListQuery,
	decodeUsageEventListQuery,
	decodeTestClockListQuery,
	decodeWebhookEndpointListQuery,
	discountListQuerySchema,
	deliveryListQuerySchema,
	DOMAIN_LANE_BASE,
	eventListQuerySchema,
	listTotalQuerySchema,
	meterListQuerySchema,
	meterUsageQuerySchema,
	paymentIntentListQuerySchema,
	paymentLinkListQuerySchema,
	paymentMethodListQuerySchema,
	payoutListQuerySchema,
	x402PaymentListQuerySchema,
	x402PaymentKeepInputSchema,
	priceIdSchema,
	priceListQuerySchema,
	priceUpdateInputSchema,
	productListQuerySchema,
	correlationSearchQuerySchema,
	receiptListQuerySchema,
	refundAttachTransactionInputSchema,
	balanceInputSchema,
	refundCreateInputSchema,
	transactionListQuerySchema,
	usageEventListQuerySchema,
	webhookEndpointListQuerySchema,
	decodeInvoiceListQuery,
	invoiceListQuerySchema,
	decodeSubscriptionListQuery,
	receiptReassignCreditInputSchema,
	receiptResolveInputSchema,
	testClockListQuerySchema,
	subscriptionListQuerySchema,
} from "./contract";
import type {
	AccountBalanceApp,
	AccountBalanceRequested,
	AccountBalanceSnapshot,
	BenefitDeleted,
	BenefitDetail,
	BenefitGrantDetail,
	BenefitGrantList,
	BenefitGrantListQueryInput,
	BenefitList,
	GithubRepositoryList,
	BenefitListQueryInput,
	CheckoutSessionDetail,
	CheckoutSessionList,
	CheckoutSessionListQueryInput,
	CheckoutSessionSummary,
	CreditNoteDetail,
	CreditNoteList,
	CreditNoteListQueryInput,
	CustomerBalanceTransaction,
	CustomerBalanceTransactionList,
	CustomerBalanceTransactionListQueryInput,
	CustomerDeleted,
	CustomerDetail,
	CustomerState,
	CustomerList,
	CustomerListQueryInput,
	CustomerSummary,
	DeliveryList,
	DeliveryListQueryInput,
	DeliverySummary,
	DiscountDeleted,
	DiscountDetail,
	DiscountList,
	DiscountListQueryInput,
	DiscountSummary,
	DomainOp,
	DomainOverview,
	OverviewMoney,
	EventDetail,
	EventList,
	EventListQueryInput,
	InvoiceDetail,
	InvoiceEmailDelivery,
	InvoiceLine,
	InvoiceLineDeleted,
	InvoiceList,
	InvoiceListQueryInput,
	InvoiceSummary,
	ListTotal,
	ListTotalQuery,
	FacetCounts,
	FacetQuery,
	MeterDetail,
	MeterList,
	MeterListQueryInput,
	MeterSummary,
	MeterUsage,
	MeterUsageQuery,
	PaymentIntentDetail,
	PaymentIntentList,
	PaymentIntentListQueryInput,
	PaymentLinkList,
	PaymentLinkListQueryInput,
	PaymentMethodDeleted,
	PaymentMethodDetail,
	PaymentMethodList,
	PaymentMethodListQueryInput,
	PayoutDetail,
	PayoutList,
	PayoutListQueryInput,
	X402PaymentDetail,
	X402PaymentList,
	X402PaymentListQueryInput,
	X402PaymentKeep,
	PriceArchived,
	PriceCreateResult,
	PriceDetail,
	PriceList,
	PriceListQueryInput,
	PriceSummary,
	ProductDeleted,
	ProductDetail,
	ProductList,
	ProductListQueryInput,
	ProductSummary,
	ProvidersReportView,
	CorrelationSearch,
	CorrelationSearchQuery,
	ReceiptDetail,
	ReceiptReassignCreditInput,
	ReceiptResolveInput,
	RefundAttachTransactionInput,
	RefundCreateInput,
	RefundDetail,
	ReceiptList,
	ReceiptListQueryInput,
	SubscriptionCancelResult,
	SubscriptionDetail,
	SubscriptionList,
	SubscriptionListQueryInput,
	SubscriptionSummary,
	TransactionDetail,
	TransactionList,
	TransactionListQueryInput,
	TestClockDeleted,
	TestClockDetail,
	TestClockList,
	TestClockListQueryInput,
	TestClockSummary,
	UsageEventList,
	UsageEventListQueryInput,
	UsageEventSummary,
	WebhookDeliveryDetail,
	WebhookEndpointDetail,
	WebhookEndpointFull,
	WebhookEndpointList,
	WebhookEndpointListQueryInput,
	WebhookEndpointSecret,
	WebhookEndpointSecretRotation,
} from "./contract";
import {
	DOMAIN_ERROR_STATUS,
	StudioDomainError,
	toDomainError,
} from "./errors";
import type { DomainFile } from "./file";
import { payoutBalanceApps } from "./provider-capabilities";
import {
	PRICE_ID_PREFIX,
	PRODUCT_ID_PREFIX,
	readBenefitDetail,
	readBenefitGrantDetail,
	readBenefitGrants,
	readBenefits,
	readGithubRepositories,
	readCheckoutSessionDetail,
	readCheckoutSessions,
	readCheckoutSessionSummary,
	readListTotal,
	readFacetCounts,
	readCounters,
	readMoneyOverview,
	readCreditNoteDetail,
	readCreditNotes,
	readCustomerBalanceTransactions,
	readCustomerName,
	INVOICE_ID_PREFIX,
	readInvoiceDetail,
	readInvoiceEmailDeliveries,
	readInvoices,
	readCustomerDetail,
	readDiscountDetail,
	readDiscounts,
	readCustomers,
	readEventDetail,
	readEvents,
	readMeterDetail,
	readMeters,
	readPaymentIntentDetail,
	readPaymentIntents,
	readPaymentLinks,
	readPaymentMethodDetail,
	readPaymentMethods,
	readPayoutDetail,
	readPayouts,
	readPriceDetail,
	readPrices,
	readProductDetail,
	readProducts,
	readCorrelationSearch,
	readCustomerPayoutTerms,
	readProviderReport,
	readReceiptDetail,
	readRefundDetail,
	readRefundTarget,
	readReceipts,
	hasUnknownRefundReference,
	readSubscriptionDetail,
	readSubscriptions,
	readSubscriptionSummary,
	readTransactionDetail,
	readTransactions,
	readUsageCustomer,
	readUsageEvents,
	readWebhookDeliveries,
	readWebhookDeliveryDetail,
	readWebhookEndpointDetail,
	readWebhookEndpoints,
	readTestClockCustomerCounts,
	readTestClockRecords,
} from "./read";
import type { DomainContext, UsageCustomer } from "./read";
import {
	readTestClockSchedules,
	upcomingClockEvents,
} from "./read-clock-schedule";
import { relatedKeys, decodeRelatedQuery, RELATED } from "./related/contract";
import type { RelatedKey, RelatedPage, RelatedQuery } from "./related/contract";
import { readRelated } from "./related/read";
import {
	archivePrice,
	attachBenefitProduct,
	attachPaymentMethod,
	attachRefundTransaction,
	cancelRefund,
	cancelSubscription,
	createBenefit,
	createCheckoutSession,
	createDiscount,
	advanceTestClock,
	createCustomer,
	createCreditNote,
	createCustomerBalanceTransaction,
	createRefund,
	creditReceipt,
	reassignReceiptCredit,
	resolveReceipt,
	voidCreditNote,
	creditNotePdf,
	createPayout,
	processPayout,
	processRefund,
	cancelPayout,
	readAccountBalance,
	requestAccountBalance,
	customerState,
	createInvoice,
	createPaymentMethod,
	createTestClock,
	createInvoiceLine,
	createMeter,
	createPrice,
	createProduct,
	createUsageEvent,
	deleteBenefit,
	deleteDiscount,
	deletePaymentMethod,
	deleteInvoiceLine,
	deleteTestClock,
	listTestClocks,
	keepSubscription,
	setSubscriptionBillingThreshold,
	finalizeInvoice,
	deleteCustomer,
	deleteProduct,
	expireCheckoutSession,
	detachBenefitProduct,
	detachPaymentMethod,
	makeDefaultPaymentMethod,
	invalidInput,
	invoicePdf,
	markInvoiceUncollectible,
	meterUsage,
	cancelSubscriptionChange,
	pauseSubscription,
	resumeSubscription,
	retrieveTestClock,
	retryWebhookDelivery,
	enableWebhookEndpoint,
	revealWebhookEndpointSecret,
	rotateWebhookEndpointSecret,
	sendWebhookEndpointTest,
	updateBenefit,
	updateDiscount,
	setProductActive,
	updateCustomer,
	updateMeter,
	updatePrice,
	updatePaymentMethod,
	updateProduct,
	updateInvoice,
	updateInvoiceLine,
	voidInvoice,
} from "./write";
import type {
	BenefitDetailOf,
	DomainWriteCallables,
	PaymentMethodDetailOf,
} from "./write";
import { keepX402Payment, readX402Payment, readX402Payments } from "./x402";

export type { CountableModel, DomainContext, DomainWhere } from "./read";
export type {
	CustomerDetail,
	CustomerInvoice,
	CustomerList,
	CustomerListQuery,
	CustomerListQueryInput,
	CustomerPaymentIntent,
	CustomerSubscription,
	CustomerSummary,
	DomainCounters,
	DomainErrorBody,
	DomainErrorCode,
	DomainOverview,
} from "./contract";
export {
	CUSTOMER_DETAIL_RELATED_LIMIT,
	CUSTOMERS_LIMIT_DEFAULT,
	CUSTOMERS_LIMIT_MAX,
	decodeCustomerListQuery,
	DOMAIN_LANE_BASE,
	encodeCustomerListQuery,
	OVERVIEW_WINDOW_MS,
} from "./contract";
export { DOMAIN_ERROR_STATUS, StudioDomainError } from "./errors";
export type { DomainWriteCallable, DomainWriteCallables } from "./write";
export { studioActor } from "./actor";
export type {
	CustomerCreateInput,
	CustomerDeleted,
	CustomerUpdateInput,
	DomainOp,
} from "./contract";
export {
	customerCreateInputSchema,
	customerDeletedSchema,
	customerUpdateInputSchema,
	domainOpSchema,
} from "./contract";

// STRUCTURAL: Write methods on DomainLane are the I/O boundary accepting raw HTTP JSON payloads forwarded by domainRoutes; each implementation immediately validates `input` via its Zod schema in write.ts.
export type DomainLane = {
	overview(): Promise<DomainOverview>;
	money(): Promise<OverviewMoney>;
	readListTotal(query: ListTotalQuery): Promise<ListTotal>;
	readFacetCounts(query: FacetQuery): Promise<FacetCounts>;
	getProviderReport(): Promise<ProvidersReportView>;
	listX402Payments(query: X402PaymentListQueryInput): Promise<X402PaymentList>;
	getX402Payment(paymentId: string): Promise<X402PaymentDetail>;
	keepX402Payment(
		paymentId: string,
		input: X402PaymentKeep,
	): Promise<X402PaymentDetail>;
	listCustomers(query: CustomerListQueryInput): Promise<CustomerList>;
	getCustomer(customerId: string): Promise<CustomerDetail>;
	getCustomerState(customerId: string): Promise<CustomerState>;
	createCustomer(input: unknown): Promise<CustomerSummary>;
	updateCustomer(customerId: string, input: unknown): Promise<CustomerSummary>;
	deleteCustomer(customerId: string): Promise<CustomerDeleted>;
	listCustomerBalanceTransactions(
		customerId: string,
		query: CustomerBalanceTransactionListQueryInput,
	): Promise<CustomerBalanceTransactionList>;
	createCustomerBalanceTransaction(
		customerId: string,
		input: unknown,
	): Promise<CustomerBalanceTransaction>;
	listPaymentIntents(
		query: PaymentIntentListQueryInput,
	): Promise<PaymentIntentList>;
	getPaymentIntent(intentId: string): Promise<PaymentIntentDetail>;
	listTransactions(query: TransactionListQueryInput): Promise<TransactionList>;
	getTransaction(transactionId: string): Promise<TransactionDetail>;
	listReceipts(query: ReceiptListQueryInput): Promise<ReceiptList>;
	getReceipt(receiptId: string): Promise<ReceiptDetail>;
	getRefund(refundId: string): Promise<RefundDetail>;
	createRefund(input: RefundCreateInput): Promise<RefundDetail>;
	processRefund(refundId: string): Promise<RefundDetail>;
	cancelRefund(refundId: string): Promise<RefundDetail>;
	attachRefundTransaction(
		refundId: string,
		input: RefundAttachTransactionInput,
	): Promise<RefundDetail>;
	searchCorrelation(query: CorrelationSearchQuery): Promise<CorrelationSearch>;
	creditReceipt(receiptId: string, input: unknown): Promise<ReceiptDetail>;
	resolveReceipt(
		receiptId: string,
		input: ReceiptResolveInput,
	): Promise<ReceiptDetail>;
	reassignReceiptCredit(
		receiptId: string,
		input: ReceiptReassignCreditInput,
	): Promise<ReceiptDetail>;
	listPaymentMethods(
		query: PaymentMethodListQueryInput,
	): Promise<PaymentMethodList>;
	getPaymentMethod(paymentMethodId: string): Promise<PaymentMethodDetail>;
	createPaymentMethod(input: unknown): Promise<PaymentMethodDetail>;
	updatePaymentMethod(
		paymentMethodId: string,
		input: unknown,
	): Promise<PaymentMethodDetail>;
	attachPaymentMethod(
		paymentMethodId: string,
		input: unknown,
	): Promise<PaymentMethodDetail>;
	detachPaymentMethod(paymentMethodId: string): Promise<PaymentMethodDetail>;
	makeDefaultPaymentMethod(
		paymentMethodId: string,
	): Promise<PaymentMethodDetail>;
	deletePaymentMethod(paymentMethodId: string): Promise<PaymentMethodDeleted>;
	listBenefits(query: BenefitListQueryInput): Promise<BenefitList>;
	getBenefit(benefitId: string): Promise<BenefitDetail>;
	listGithubRepositories(): Promise<GithubRepositoryList>;
	createBenefit(input: unknown): Promise<BenefitDetail>;
	updateBenefit(benefitId: string, input: unknown): Promise<BenefitDetail>;
	deleteBenefit(benefitId: string): Promise<BenefitDeleted>;
	attachBenefitProduct(
		benefitId: string,
		input: unknown,
	): Promise<BenefitDetail>;
	detachBenefitProduct(
		benefitId: string,
		productId: string,
	): Promise<BenefitDetail>;
	listBenefitGrants(
		query: BenefitGrantListQueryInput,
	): Promise<BenefitGrantList>;
	getBenefitGrant(grantId: string): Promise<BenefitGrantDetail>;
	listEvents(query: EventListQueryInput): Promise<EventList>;
	getEvent(eventId: string): Promise<EventDetail>;
	listWebhookEndpoints(
		query: WebhookEndpointListQueryInput,
	): Promise<WebhookEndpointList>;
	getWebhookEndpoint(endpointId: string): Promise<WebhookEndpointDetail>;
	enableWebhookEndpoint(endpointId: string): Promise<WebhookEndpointFull>;
	rotateWebhookEndpointSecret(
		endpointId: string,
		input: unknown,
	): Promise<WebhookEndpointSecretRotation>;
	sendWebhookEndpointTest(endpointId: string): Promise<DeliverySummary>;
	revealWebhookEndpointSecret(
		endpointId: string,
	): Promise<WebhookEndpointSecret>;
	listWebhookDeliveries(query: DeliveryListQueryInput): Promise<DeliveryList>;
	getWebhookDelivery(deliveryId: string): Promise<WebhookDeliveryDetail>;
	retryWebhookDelivery(deliveryId: string): Promise<DeliverySummary>;
	listProducts(query: ProductListQueryInput): Promise<ProductList>;
	getProduct(productId: string): Promise<ProductDetail>;
	createProduct(input: unknown): Promise<ProductSummary>;
	updateProduct(productId: string, input: unknown): Promise<ProductSummary>;
	archiveProduct(productId: string): Promise<ProductSummary>;
	unarchiveProduct(productId: string): Promise<ProductSummary>;
	deleteProduct(productId: string): Promise<ProductDeleted>;
	listPrices(query: PriceListQueryInput): Promise<PriceList>;
	getPrice(priceId: string): Promise<PriceDetail>;
	createPrice(input: unknown): Promise<PriceCreateResult>;
	updatePrice(priceId: string, input: unknown): Promise<PriceSummary>;
	archivePrice(priceId: string): Promise<PriceArchived>;
	listMeters(query: MeterListQueryInput): Promise<MeterList>;
	getMeter(meterId: string): Promise<MeterDetail>;
	listDiscounts(query: DiscountListQueryInput): Promise<DiscountList>;
	getDiscount(discountId: string): Promise<DiscountDetail>;
	createDiscount(input: unknown): Promise<DiscountSummary>;
	updateDiscount(discountId: string, input: unknown): Promise<DiscountSummary>;
	deleteDiscount(discountId: string): Promise<DiscountDeleted>;
	listInvoices(query: InvoiceListQueryInput): Promise<InvoiceList>;
	getInvoice(invoiceId: string): Promise<InvoiceDetail>;
	getInvoiceEmailDeliveries(
		invoiceId: string,
	): Promise<InvoiceEmailDelivery[] | null>;
	createInvoice(input: unknown): Promise<InvoiceSummary>;
	updateInvoice(invoiceId: string, input: unknown): Promise<InvoiceSummary>;
	finalizeInvoice(invoiceId: string): Promise<InvoiceSummary>;
	voidInvoice(invoiceId: string): Promise<InvoiceSummary>;
	markInvoiceUncollectible(invoiceId: string): Promise<InvoiceSummary>;
	getInvoicePdf(invoiceId: string): Promise<DomainFile>;
	createInvoiceLine(invoiceId: string, input: unknown): Promise<InvoiceLine>;
	updateInvoiceLine(
		invoiceId: string,
		lineId: string,
		input: unknown,
	): Promise<InvoiceLine>;
	deleteInvoiceLine(
		invoiceId: string,
		lineId: string,
	): Promise<InvoiceLineDeleted>;
	listCreditNotes(query: CreditNoteListQueryInput): Promise<CreditNoteList>;
	getCreditNote(creditNoteId: string): Promise<CreditNoteDetail>;
	createCreditNote(input: unknown): Promise<CreditNoteDetail>;
	voidCreditNote(creditNoteId: string): Promise<CreditNoteDetail>;
	getCreditNotePdf(creditNoteId: string): Promise<DomainFile>;
	listPayouts(query: PayoutListQueryInput): Promise<PayoutList>;
	getPayout(payoutId: string): Promise<PayoutDetail>;
	createPayout(input: unknown): Promise<PayoutDetail>;
	processPayout(payoutId: string): Promise<PayoutDetail>;
	cancelPayout(payoutId: string): Promise<PayoutDetail>;
	getAccountBalance(app?: AccountBalanceApp): Promise<AccountBalanceSnapshot>;
	requestAccountBalance(
		app?: AccountBalanceApp,
	): Promise<AccountBalanceRequested>;
	listSubscriptions(
		query: SubscriptionListQueryInput,
	): Promise<SubscriptionList>;
	getSubscription(subscriptionId: string): Promise<SubscriptionDetail>;
	cancelSubscription(
		subscriptionId: string,
		input: unknown,
	): Promise<SubscriptionCancelResult>;
	keepSubscription(subscriptionId: string): Promise<SubscriptionSummary>;
	cancelSubscriptionChange(
		subscriptionId: string,
		input: unknown,
	): Promise<SubscriptionSummary>;
	setSubscriptionBillingThreshold(
		subscriptionId: string,
		input: unknown,
	): Promise<SubscriptionSummary>;
	pauseSubscription(
		subscriptionId: string,
		input: unknown,
	): Promise<SubscriptionSummary>;
	resumeSubscription(
		subscriptionId: string,
		input: unknown,
	): Promise<SubscriptionSummary>;
	listCheckoutSessions(
		query: CheckoutSessionListQueryInput,
	): Promise<CheckoutSessionList>;
	getCheckoutSession(sessionId: string): Promise<CheckoutSessionDetail>;
	createCheckoutSession(input: unknown): Promise<CheckoutSessionSummary>;
	expireCheckoutSession(sessionId: string): Promise<CheckoutSessionSummary>;
	listPaymentLinks(query: PaymentLinkListQueryInput): Promise<PaymentLinkList>;
	listUsageEvents(query: UsageEventListQueryInput): Promise<UsageEventList>;
	createMeter(input: unknown): Promise<MeterSummary>;
	updateMeter(meterId: string, input: unknown): Promise<MeterSummary>;
	getMeterUsage(meterId: string, query: MeterUsageQuery): Promise<MeterUsage>;
	createUsageEvent(input: unknown): Promise<UsageEventSummary>;
	listTestClocks(query: TestClockListQueryInput): Promise<TestClockList>;
	getTestClock(testClockId: string): Promise<TestClockDetail>;
	createTestClock(input: unknown): Promise<TestClockSummary>;
	advanceTestClock(
		testClockId: string,
		input: unknown,
	): Promise<TestClockSummary>;
	deleteTestClock(testClockId: string): Promise<TestClockDeleted>;
	listRelated<K extends RelatedKey>(
		key: K,
		parentId: string,
		query: RelatedQuery<K>,
	): Promise<RelatedPage<K>>;
};

export type DomainRouteResult = { status: number; body: unknown };

export type DomainRoute = {
	method: "GET" | "POST" | "PUT" | "DELETE";
	op: DomainOp | `related.${RelatedKey}`;
	path: string;
	// STRUCTURAL: HTTP route boundary receiving raw JSON-parsed request payloads before per-route or write-boundary Zod validation.
	handle(url: URL, body?: unknown): Promise<DomainRouteResult>;
};

export type DomainMatch =
	| { ok: true; route: DomainRoute }
	| { ok: false; reason: "unknown_route" }
	| { ok: false; reason: "method_not_allowed"; allow: string[] };

const invalidQuery = (
	error: z.ZodError,
	whenEmpty: string,
): StudioDomainError => {
	const issue = error.issues[0];
	return new StudioDomainError(
		"invalid_query",
		issue === undefined
			? whenEmpty
			: `${issue.path.join(".") || "query"}: ${issue.message}`,
	);
};

export const createDomainLane = (input: {
	ctxPromise: Promise<DomainContext>;
	api: DomainWriteCallables | null;
	now?: (() => Date) | undefined;
}): DomainLane => {
	const settled = input.ctxPromise.then(
		(ctx) => ({ ok: true, ctx }) as const,
		(cause: unknown) =>
			({
				ok: false,
				reason:
					(cause instanceof Error ? cause.message : String(cause ?? "")).split(
						"\n",
					)[0] ?? "unknown error",
			}) as const,
	);

	const context = async (): Promise<DomainContext> => {
		const result = await settled;
		if (!result.ok) {
			throw new StudioDomainError(
				"domain_unavailable",
				`the instance's context never booted, so no domain data can be read: ${result.reason}`,
			);
		}
		return result.ctx;
	};

	const now = input.now ?? (() => new Date());

	const run = async <T>(
		read: (ctx: DomainContext) => Promise<T>,
	): Promise<T> => {
		const ctx = await context();
		try {
			return await read(ctx);
		} catch (error) {
			throw toDomainError(error);
		}
	};

	const callables = (): DomainWriteCallables => {
		if (input.api === null) {
			throw new StudioDomainError(
				"domain_unavailable",
				"this instance exposes no `$api`, so studio has no way to run a write through the sdk; upgrade the app's @senly/core to a release that exposes it.",
			);
		}
		return input.api;
	};

	const resolveBalanceApp = async (app?: AccountBalanceApp) => {
		const { paymentRegistry } = await context();
		const apps = payoutBalanceApps(paymentRegistry);
		if (app === undefined && apps.length > 1)
			throw new StudioDomainError(
				"invalid_input",
				"Choose one balance account.",
			);
		if (
			app !== undefined &&
			!apps.some((current) => current.app === app) &&
			app !== paymentRegistry?.accountBalanceApps?.()?.collect
		)
			throw new StudioDomainError(
				"invalid_input",
				"This account is unavailable.",
			);
		const selected = app ?? apps[0]?.app;
		if (!selected)
			throw new StudioDomainError(
				"payout_initiator_not_configured",
				"No payout balance is configured.",
			);
		return selected;
	};
	const receiptInvoiceCurrencies = (receiptId: string, invoiceId: string) =>
		run(async (ctx) => {
			const [[receipt], invoice] = await Promise.all([
				ctx.adapter.findMany({
					model: "payment_receipts",
					where: [{ field: "id", value: receiptId }],
					limit: 1,
				}),
				ctx.internalAdapter.findInvoiceById(
					invoiceId.slice(INVOICE_ID_PREFIX.length),
				),
			]);
			if (!receipt?.currency)
				throw new StudioDomainError("unknown_receipt", "Receipt not found.");
			if (!invoice?.currency)
				throw new StudioDomainError("unknown_invoice", "Invoice not found.");
			return { receipt: receipt.currency, invoice: invoice.currency };
		});

	const customerNameOf = (customerId: string): Promise<string | null> =>
		run((ctx) => readCustomerName(ctx, customerId));

	const subscriptionSummaryOf = (
		subscriptionId: string,
	): Promise<SubscriptionSummary> =>
		run((ctx) => readSubscriptionSummary(ctx, subscriptionId));

	const pendingScheduleOf = (subscriptionId: string): Promise<string | null> =>
		run(
			async (ctx) =>
				(
					await ctx.internalAdapter.findPendingSubscriptionSchedule(
						subscriptionId,
					)
				)?.id ?? null,
		);

	const checkoutSessionSummaryOf = (
		sessionId: string,
	): Promise<CheckoutSessionSummary> =>
		run((ctx) => readCheckoutSessionSummary(ctx, sessionId, now()));

	const usageCustomerOf = (customerId: string): Promise<UsageCustomer | null> =>
		run((ctx) => readUsageCustomer(ctx, customerId));

	const paymentMethodDetailOf: PaymentMethodDetailOf = (paymentMethodId) =>
		run((ctx) => readPaymentMethodDetail(ctx, paymentMethodId));

	const benefitDetailOf: BenefitDetailOf = (benefitId) =>
		run((ctx) => readBenefitDetail(ctx, benefitId));

	const customerClockOf = async (
		testClockId: string,
	): Promise<CustomerDetail["testClock"]> => {
		if (input.api === null) return null;
		const id = testClockId.startsWith("clock_")
			? testClockId
			: `clock_${testClockId}`;
		try {
			const clock = await retrieveTestClock(input.api, id);
			return { id: clock.id, name: clock.name, frozenTime: clock.frozenTime };
		} catch {
			return null;
		}
	};

	return {
		overview: async () => {
			const at = now();
			return {
				counters: await run((ctx) => readCounters(ctx, at)),
				generatedAt: at.toISOString(),
			};
		},
		money: () => {
			const at = now();
			return run((ctx) => readMoneyOverview(ctx, at));
		},
		readListTotal: (query) => {
			const parsed = listTotalQuerySchema.safeParse(query);
			if (!parsed.success) {
				return Promise.reject(
					invalidQuery(parsed.error, "the count query could not be parsed."),
				);
			}
			return run((ctx) => readListTotal(ctx, parsed.data.resource));
		},
		readFacetCounts: (query) => {
			const parsed = facetQuerySchema.safeParse(query);
			if (!parsed.success) {
				return Promise.reject(
					invalidQuery(parsed.error, "the facet query could not be parsed."),
				);
			}
			return run((ctx) => readFacetCounts(ctx, parsed.data));
		},
		getProviderReport: () => run(async (ctx) => readProviderReport(ctx)),
		listX402Payments: async (query) => {
			const parsed = x402PaymentListQuerySchema.safeParse(query);
			if (!parsed.success) {
				throw invalidQuery(
					parsed.error,
					"the x402 payment query could not be parsed.",
				);
			}
			const ctx = await context();
			return readX402Payments(callables(), ctx.paymentRegistry, parsed.data);
		},
		getX402Payment: async (paymentId) =>
			readX402Payment(
				callables(),
				(await context()).paymentRegistry,
				paymentId,
			),
		keepX402Payment: async (paymentId, payload) =>
			keepX402Payment(
				callables(),
				(await context()).paymentRegistry,
				paymentId,
				payload,
			),
		listCustomers: (query) => {
			const parsed = customerListQuerySchema.safeParse(query);
			if (!parsed.success) {
				return Promise.reject(
					invalidQuery(parsed.error, "the customer query could not be parsed."),
				);
			}
			return run((ctx) => readCustomers(ctx, parsed.data));
		},
		getCustomer: (customerId) =>
			run((ctx) => readCustomerDetail(ctx, customerId, customerClockOf)),
		getCustomerState: async (customerId) =>
			customerState(callables(), customerId),
		createCustomer: async (payload) => createCustomer(callables(), payload),
		updateCustomer: async (customerId, payload) =>
			updateCustomer(callables(), customerId, payload),
		deleteCustomer: async (customerId) =>
			deleteCustomer(callables(), customerId),
		listCustomerBalanceTransactions: (customerId, query) => {
			const parsed = customerBalanceTransactionListQuerySchema.safeParse(query);
			if (!parsed.success) {
				return Promise.reject(
					invalidQuery(
						parsed.error,
						"the balance history query could not be parsed.",
					),
				);
			}
			return run((ctx) =>
				readCustomerBalanceTransactions(ctx, customerId, parsed.data),
			);
		},
		createCustomerBalanceTransaction: async (customerId, payload) =>
			createCustomerBalanceTransaction(callables(), customerId, payload),
		listPaymentIntents: (query) => {
			const parsed = paymentIntentListQuerySchema.safeParse(query);
			if (!parsed.success) {
				return Promise.reject(
					invalidQuery(
						parsed.error,
						"the payment intent query could not be parsed.",
					),
				);
			}
			return run((ctx) => readPaymentIntents(ctx, parsed.data));
		},
		getPaymentIntent: (intentId) =>
			run((ctx) => readPaymentIntentDetail(ctx, intentId)),
		listTransactions: (query) => {
			const parsed = transactionListQuerySchema.safeParse(query);
			if (!parsed.success) {
				return Promise.reject(
					invalidQuery(
						parsed.error,
						"the transaction query could not be parsed.",
					),
				);
			}
			return run((ctx) => readTransactions(ctx, parsed.data));
		},
		getTransaction: (transactionId) =>
			run((ctx) => readTransactionDetail(ctx, transactionId)),
		listReceipts: (query) => {
			const parsed = receiptListQuerySchema.safeParse(query);
			if (!parsed.success) {
				return Promise.reject(
					invalidQuery(parsed.error, "the receipt query could not be parsed."),
				);
			}
			return run((ctx) => readReceipts(ctx, parsed.data));
		},
		getReceipt: (receiptId) => run((ctx) => readReceiptDetail(ctx, receiptId)),
		getRefund: (refundId) => run((ctx) => readRefundDetail(ctx, refundId)),
		createRefund: async (payload) =>
			createRefund(
				callables(),
				payload,
				(id) => run((ctx) => readRefundDetail(ctx, id)),
				(id, key) => run((ctx) => readRefundTarget(ctx, id, key)),
				(reference, id) =>
					run((ctx) => hasUnknownRefundReference(ctx, reference, id)),
			),
		processRefund: async (refundId) =>
			processRefund(callables(), refundId, (id) =>
				run((ctx) => readRefundDetail(ctx, id)),
			),
		cancelRefund: async (refundId) =>
			cancelRefund(callables(), refundId, (id) =>
				run((ctx) => readRefundDetail(ctx, id)),
			),
		attachRefundTransaction: async (refundId, payload) =>
			attachRefundTransaction(callables(), refundId, payload, (id) =>
				run((ctx) => readRefundDetail(ctx, id)),
			),
		searchCorrelation: (query) => {
			const parsed = correlationSearchQuerySchema.safeParse(query);
			if (!parsed.success) {
				return Promise.reject(
					invalidQuery(parsed.error, "the search term could not be parsed."),
				);
			}
			return run((ctx) => readCorrelationSearch(ctx, parsed.data));
		},
		creditReceipt: async (receiptId, payload) =>
			creditReceipt(
				callables(),
				receiptId,
				payload,
				(id) => run((ctx) => readReceiptDetail(ctx, id)),
				receiptInvoiceCurrencies,
			),
		resolveReceipt: async (receiptId, payload) =>
			resolveReceipt(
				callables(),
				receiptId,
				payload,
				(id) => run((ctx) => readReceiptDetail(ctx, id)),
				receiptInvoiceCurrencies,
			),
		reassignReceiptCredit: async (receiptId, payload) =>
			reassignReceiptCredit(callables(), receiptId, payload, (id) =>
				run((ctx) => readReceiptDetail(ctx, id)),
			),
		listPaymentMethods: (query) => {
			const parsed = paymentMethodListQuerySchema.safeParse(query);
			if (!parsed.success) {
				return Promise.reject(
					invalidQuery(
						parsed.error,
						"the payment method query could not be parsed.",
					),
				);
			}
			return run((ctx) => readPaymentMethods(ctx, parsed.data));
		},
		getPaymentMethod: paymentMethodDetailOf,
		createPaymentMethod: async (payload) =>
			createPaymentMethod(
				async (customerId) => {
					const ctx = await context();
					const customer =
						await ctx.internalAdapter.findCustomerById(customerId);
					if (!customer)
						throw new StudioDomainError(
							"unknown_customer",
							"The customer could not be found.",
						);
					return phoneNetworks(
						readProviderReport(ctx),
						!!customer.test_clock_id,
					);
				},
				callables(),
				payload,
				paymentMethodDetailOf,
			),
		updatePaymentMethod: async (paymentMethodId, payload) =>
			updatePaymentMethod(
				callables(),
				paymentMethodId,
				payload,
				paymentMethodDetailOf,
			),
		attachPaymentMethod: async (paymentMethodId, payload) =>
			attachPaymentMethod(
				callables(),
				paymentMethodId,
				payload,
				paymentMethodDetailOf,
			),
		detachPaymentMethod: async (paymentMethodId) =>
			detachPaymentMethod(callables(), paymentMethodId, paymentMethodDetailOf),
		makeDefaultPaymentMethod: async (paymentMethodId) =>
			makeDefaultPaymentMethod(
				callables(),
				paymentMethodId,
				paymentMethodDetailOf,
			),
		deletePaymentMethod: async (paymentMethodId) =>
			deletePaymentMethod(callables(), paymentMethodId),
		listBenefits: (query) => {
			const parsed = benefitListQuerySchema.safeParse(query);
			if (!parsed.success) {
				return Promise.reject(
					invalidQuery(parsed.error, "the benefit query could not be parsed."),
				);
			}
			return run((ctx) => readBenefits(ctx, parsed.data));
		},
		getBenefit: benefitDetailOf,
		listGithubRepositories: () => run((ctx) => readGithubRepositories(ctx)),
		createBenefit: async (payload) =>
			createBenefit(callables(), payload, benefitDetailOf),
		updateBenefit: async (benefitId, payload) =>
			updateBenefit(callables(), benefitId, payload, benefitDetailOf),
		deleteBenefit: async (benefitId) => deleteBenefit(callables(), benefitId),
		attachBenefitProduct: async (benefitId, payload) =>
			attachBenefitProduct(callables(), benefitId, payload, benefitDetailOf),
		detachBenefitProduct: async (benefitId, productId) =>
			detachBenefitProduct(callables(), benefitId, productId, benefitDetailOf),
		listBenefitGrants: (query) => {
			const parsed = benefitGrantListQuerySchema.safeParse(query);
			if (!parsed.success) {
				return Promise.reject(
					invalidQuery(
						parsed.error,
						"the benefit grant query could not be parsed.",
					),
				);
			}
			return run((ctx) => readBenefitGrants(ctx, parsed.data));
		},
		getBenefitGrant: (grantId) =>
			run((ctx) => readBenefitGrantDetail(ctx, grantId)),
		listEvents: (query) => {
			const parsed = eventListQuerySchema.safeParse(query);
			if (!parsed.success) {
				return Promise.reject(
					invalidQuery(parsed.error, "the event query could not be parsed."),
				);
			}
			return run((ctx) => readEvents(ctx, parsed.data));
		},
		getEvent: (eventId) => run((ctx) => readEventDetail(ctx, eventId)),
		listWebhookEndpoints: (query) => {
			const parsed = webhookEndpointListQuerySchema.safeParse(query);
			if (!parsed.success) {
				return Promise.reject(
					invalidQuery(
						parsed.error,
						"the webhook endpoint query could not be parsed.",
					),
				);
			}
			return run((ctx) => readWebhookEndpoints(ctx, parsed.data, now()));
		},
		getWebhookEndpoint: (endpointId) =>
			run((ctx) => readWebhookEndpointDetail(ctx, endpointId)),
		enableWebhookEndpoint: async (endpointId) =>
			enableWebhookEndpoint(callables(), endpointId),
		sendWebhookEndpointTest: async (endpointId) =>
			sendWebhookEndpointTest(callables(), endpointId),
		rotateWebhookEndpointSecret: async (endpointId, payload) =>
			rotateWebhookEndpointSecret(callables(), endpointId, payload),
		revealWebhookEndpointSecret: async (endpointId) =>
			revealWebhookEndpointSecret(callables(), endpointId),
		listWebhookDeliveries: (query) => {
			const parsed = deliveryListQuerySchema.safeParse(query);
			if (!parsed.success) {
				return Promise.reject(
					invalidQuery(
						parsed.error,
						"the webhook delivery query could not be parsed.",
					),
				);
			}
			return run((ctx) => readWebhookDeliveries(ctx, parsed.data));
		},
		getWebhookDelivery: (deliveryId) =>
			run((ctx) => readWebhookDeliveryDetail(ctx, deliveryId)),
		retryWebhookDelivery: async (deliveryId) =>
			retryWebhookDelivery(callables(), deliveryId),
		listProducts: (query) => {
			const parsed = productListQuerySchema.safeParse(query);
			if (!parsed.success) {
				return Promise.reject(
					invalidQuery(parsed.error, "the product query could not be parsed."),
				);
			}
			return run((ctx) => readProducts(ctx, parsed.data));
		},
		getProduct: (productId) => run((ctx) => readProductDetail(ctx, productId)),
		createProduct: async (payload) => createProduct(callables(), payload),
		updateProduct: async (productId, payload) =>
			updateProduct(callables(), productId, payload),
		archiveProduct: async (productId) =>
			setProductActive(callables(), productId, false),
		unarchiveProduct: async (productId) =>
			setProductActive(callables(), productId, true),
		deleteProduct: async (productId) => deleteProduct(callables(), productId),
		listPrices: (query) => {
			const parsed = priceListQuerySchema.safeParse(query);
			if (!parsed.success) {
				return Promise.reject(
					invalidQuery(parsed.error, "the price query could not be parsed."),
				);
			}
			return run((ctx) => readPrices(ctx, parsed.data));
		},
		getPrice: (priceId) => run((ctx) => readPriceDetail(ctx, priceId)),
		createPrice: async (payload) => createPrice(callables(), payload),
		updatePrice: async (priceId, payload) => {
			const api = callables();
			const parsed = priceUpdateInputSchema.safeParse(payload);
			if (!parsed.success) throw invalidInput(parsed.error);
			const defaultPriceId = await run((ctx) =>
				readDefaultPriceId(ctx, priceId),
			);
			return updatePrice(api, priceId, payload, defaultPriceId);
		},
		archivePrice: async (priceId) => archivePrice(callables(), priceId),
		listMeters: (query) => {
			const parsed = meterListQuerySchema.safeParse(query);
			if (!parsed.success) {
				return Promise.reject(
					invalidQuery(parsed.error, "the meter query could not be parsed."),
				);
			}
			return run((ctx) => readMeters(ctx, parsed.data, now()));
		},
		getMeter: (meterId) => run((ctx) => readMeterDetail(ctx, meterId)),
		listDiscounts: (query) => {
			const parsed = discountListQuerySchema.safeParse(query);
			if (!parsed.success) {
				return Promise.reject(
					invalidQuery(parsed.error, "the discount query could not be parsed."),
				);
			}
			return run((ctx) => readDiscounts(ctx, parsed.data, now()));
		},
		getDiscount: (discountId) =>
			run((ctx) => readDiscountDetail(ctx, discountId, now())),
		createDiscount: async (payload) =>
			createDiscount(callables(), payload, now()),
		updateDiscount: async (discountId, payload) =>
			updateDiscount(callables(), discountId, payload, now()),
		deleteDiscount: async (discountId) =>
			deleteDiscount(callables(), discountId),
		listInvoices: (query) => {
			const parsed = invoiceListQuerySchema.safeParse(query);
			if (!parsed.success) {
				return Promise.reject(
					invalidQuery(parsed.error, "the invoice query could not be parsed."),
				);
			}
			return run((ctx) => readInvoices(ctx, parsed.data));
		},
		getInvoice: (invoiceId) => run((ctx) => readInvoiceDetail(ctx, invoiceId)),
		getInvoiceEmailDeliveries: (invoiceId) =>
			run((ctx) => readInvoiceEmailDeliveries(ctx, invoiceId)),
		createInvoice: async (payload) =>
			createInvoice(callables(), payload, customerNameOf),
		updateInvoice: async (invoiceId, payload) =>
			updateInvoice(callables(), invoiceId, payload, customerNameOf),
		finalizeInvoice: async (invoiceId) =>
			finalizeInvoice(callables(), invoiceId, customerNameOf),
		voidInvoice: async (invoiceId) =>
			voidInvoice(callables(), invoiceId, customerNameOf),
		markInvoiceUncollectible: async (invoiceId) =>
			markInvoiceUncollectible(callables(), invoiceId, customerNameOf),
		getInvoicePdf: async (invoiceId) => invoicePdf(callables(), invoiceId),
		createInvoiceLine: async (invoiceId, payload) =>
			createInvoiceLine(callables(), invoiceId, payload),
		updateInvoiceLine: async (invoiceId, lineId, payload) =>
			updateInvoiceLine(callables(), invoiceId, lineId, payload),
		deleteInvoiceLine: async (invoiceId, lineId) =>
			deleteInvoiceLine(callables(), invoiceId, lineId),
		listCreditNotes: (query) => {
			const parsed = creditNoteListQuerySchema.safeParse(query);
			if (!parsed.success) {
				return Promise.reject(
					invalidQuery(
						parsed.error,
						"the credit note query could not be parsed.",
					),
				);
			}
			return run((ctx) => readCreditNotes(ctx, parsed.data));
		},
		getCreditNote: (creditNoteId) =>
			run((ctx) => readCreditNoteDetail(ctx, creditNoteId)),
		createCreditNote: async (payload) =>
			createCreditNote(callables(), payload, (id) =>
				run((ctx) => readCreditNoteDetail(ctx, id)),
			),
		voidCreditNote: async (creditNoteId) =>
			voidCreditNote(callables(), creditNoteId, (id) =>
				run((ctx) => readCreditNoteDetail(ctx, id)),
			),
		getCreditNotePdf: async (creditNoteId) =>
			creditNotePdf(callables(), creditNoteId),
		listPayouts: (query) => {
			const parsed = payoutListQuerySchema.safeParse(query);
			if (!parsed.success) {
				return Promise.reject(
					invalidQuery(parsed.error, "the payout query could not be parsed."),
				);
			}
			return run((ctx) => readPayouts(ctx, parsed.data));
		},
		getPayout: (payoutId) => run((ctx) => readPayoutDetail(ctx, payoutId)),
		createPayout: async (payload) =>
			createPayout(
				callables(),
				payload,
				(id) => run((ctx) => readPayoutDetail(ctx, id)),
				(input) => run((ctx) => readCustomerPayoutTerms(ctx, input)),
			),
		processPayout: async (payoutId) =>
			processPayout(callables(), payoutId, (id) =>
				run((ctx) => readPayoutDetail(ctx, id)),
			),
		cancelPayout: async (payoutId) =>
			cancelPayout(callables(), payoutId, (id) =>
				run((ctx) => readPayoutDetail(ctx, id)),
			),
		getAccountBalance: async (app) => {
			const selected = await resolveBalanceApp(app);
			return readAccountBalance(callables(), selected);
		},
		requestAccountBalance: async (app) => {
			const selected = await resolveBalanceApp(app);
			return requestAccountBalance(callables(), selected);
		},
		listSubscriptions: (query) => {
			const parsed = subscriptionListQuerySchema.safeParse(query);
			if (!parsed.success) {
				return Promise.reject(
					invalidQuery(
						parsed.error,
						"the subscription query could not be parsed.",
					),
				);
			}
			return run((ctx) => readSubscriptions(ctx, parsed.data));
		},
		getSubscription: (subscriptionId) =>
			run((ctx) => readSubscriptionDetail(ctx, subscriptionId)),
		cancelSubscription: async (subscriptionId, payload) =>
			cancelSubscription(
				callables(),
				subscriptionId,
				payload,
				subscriptionSummaryOf,
			),
		keepSubscription: async (subscriptionId) =>
			keepSubscription(callables(), subscriptionId, subscriptionSummaryOf),
		cancelSubscriptionChange: async (subscriptionId, payload) =>
			cancelSubscriptionChange(
				callables(),
				subscriptionId,
				payload,
				subscriptionSummaryOf,
				pendingScheduleOf,
			),
		setSubscriptionBillingThreshold: async (subscriptionId, payload) =>
			setSubscriptionBillingThreshold(
				callables(),
				subscriptionId,
				payload,
				subscriptionSummaryOf,
			),
		pauseSubscription: async (subscriptionId, payload) =>
			pauseSubscription(
				callables(),
				subscriptionId,
				payload,
				subscriptionSummaryOf,
			),
		resumeSubscription: async (subscriptionId, payload) =>
			resumeSubscription(
				callables(),
				subscriptionId,
				payload,
				subscriptionSummaryOf,
			),
		listCheckoutSessions: (query) => {
			const parsed = checkoutSessionListQuerySchema.safeParse(query);
			if (!parsed.success) {
				return Promise.reject(
					invalidQuery(
						parsed.error,
						"the checkout session query could not be parsed.",
					),
				);
			}
			return run((ctx) => readCheckoutSessions(ctx, parsed.data, now()));
		},
		getCheckoutSession: (sessionId) =>
			run((ctx) => readCheckoutSessionDetail(ctx, sessionId, now())),
		createCheckoutSession: async (payload) =>
			createCheckoutSession(callables(), payload, checkoutSessionSummaryOf),
		expireCheckoutSession: async (sessionId) =>
			expireCheckoutSession(callables(), sessionId, checkoutSessionSummaryOf),
		listPaymentLinks: (query) => {
			const parsed = paymentLinkListQuerySchema.safeParse(query);
			if (!parsed.success) {
				return Promise.reject(
					invalidQuery(
						parsed.error,
						"the payment link query could not be parsed.",
					),
				);
			}
			return run((ctx) => readPaymentLinks(ctx, parsed.data));
		},
		listUsageEvents: (query) => {
			const parsed = usageEventListQuerySchema.safeParse(query);
			if (!parsed.success) {
				return Promise.reject(
					invalidQuery(
						parsed.error,
						"the usage event query could not be parsed.",
					),
				);
			}
			return run((ctx) => readUsageEvents(ctx, parsed.data));
		},
		createMeter: async (payload) => createMeter(callables(), payload),
		updateMeter: async (meterId, payload) =>
			updateMeter(callables(), meterId, payload),
		getMeterUsage: async (meterId, query) => {
			const api = callables();
			const parsed = meterUsageQuerySchema.safeParse(query);
			if (!parsed.success) {
				throw invalidQuery(
					parsed.error,
					"the usage query could not be parsed.",
				);
			}
			return meterUsage(api, meterId, parsed.data);
		},
		createUsageEvent: async (payload) =>
			createUsageEvent(callables(), payload, usageCustomerOf, now()),
		listTestClocks: async (query) => {
			const parsed = testClockListQuerySchema.safeParse(query);
			if (!parsed.success) {
				throw invalidQuery(
					parsed.error,
					"the test clock query could not be parsed.",
				);
			}
			const page = await listTestClocks(callables(), parsed.data);
			const [counts, schedules] = await Promise.all([
				run((ctx) =>
					readTestClockCustomerCounts(
						ctx,
						page.data.map((clock) => clock.id),
					),
				),
				run((ctx) => readTestClockSchedules(ctx, page.data)),
			]);
			return {
				data: page.data.map((clock, index) => ({
					...clock,
					customerCount: counts[index] ?? 0,
					subscriptionCount: schedules[index]?.subscriptionCount ?? 0,
					nextEvent: schedules[index]?.nextEvent ?? null,
				})),
				hasMore: page.hasMore,
			};
		},
		getTestClock: async (testClockId) => {
			const clock = await retrieveTestClock(callables(), testClockId);
			const records = await run((ctx) => readTestClockRecords(ctx, clock.id));
			return {
				clock,
				...records,
				upcoming: upcomingClockEvents(records.subscriptions, clock.frozenTime),
			};
		},
		createTestClock: async (payload) => createTestClock(callables(), payload),
		advanceTestClock: async (testClockId, payload) =>
			advanceTestClock(callables(), testClockId, payload),
		deleteTestClock: async (testClockId) =>
			deleteTestClock(callables(), testClockId),
		listRelated: (key, parentId, query) =>
			run((ctx) => readRelated(ctx, key, parentId, query, now())),
	};
};

const readDefaultPriceId = async (
	ctx: DomainContext,
	priceId: string,
): Promise<string | null> => {
	if (!priceIdSchema.safeParse(priceId).success) {
		throw new StudioDomainError(
			"unknown_price",
			`"${priceId}" is not a price id.`,
		);
	}
	const price = await ctx.internalAdapter.findPriceById(
		priceId.slice(PRICE_ID_PREFIX.length),
		{ includeArchived: true },
	);
	if (price === null) {
		throw new StudioDomainError(
			"unknown_price",
			`no price "${priceId}" on this instance.`,
		);
	}
	const product = await ctx.internalAdapter.findProductById(
		price.product_id.slice(PRODUCT_ID_PREFIX.length),
	);
	return product?.default_price?.id ?? null;
};

const ID_SEGMENT = ":id";

const CUSTOMERS_PATH = `${DOMAIN_LANE_BASE}/customers`;
const CUSTOMER_DETAIL_PATH = `${CUSTOMERS_PATH}/${ID_SEGMENT}`;
const CUSTOMER_STATE_PATH = `${CUSTOMER_DETAIL_PATH}/state`;
const BALANCE_TRANSACTIONS_SEGMENT = "balance-transactions";
const CUSTOMER_BALANCE_TRANSACTIONS_PATH = `${CUSTOMER_DETAIL_PATH}/${BALANCE_TRANSACTIONS_SEGMENT}`;

const PAYMENT_INTENTS_PATH = `${DOMAIN_LANE_BASE}/payment-intents`;
const PAYMENT_INTENT_DETAIL_PATH = `${PAYMENT_INTENTS_PATH}/${ID_SEGMENT}`;
const TRANSACTIONS_PATH = `${DOMAIN_LANE_BASE}/transactions`;
const TRANSACTION_DETAIL_PATH = `${TRANSACTIONS_PATH}/${ID_SEGMENT}`;
const RECEIPTS_PATH = `${DOMAIN_LANE_BASE}/receipts`;
const RECEIPT_DETAIL_PATH = `${RECEIPTS_PATH}/${ID_SEGMENT}`;
const PROVIDER_REPORT_PATH = `${DOMAIN_LANE_BASE}/provider_report`;
const COUNTS_PATH = `${DOMAIN_LANE_BASE}/counts`;
const FACETS_PATH = `${DOMAIN_LANE_BASE}/facets`;
const REFUNDS_PATH = `${DOMAIN_LANE_BASE}/refunds`;
const REFUND_DETAIL_PATH = `${REFUNDS_PATH}/${ID_SEGMENT}`;
const REFUND_PROCESS_PATH = `${REFUND_DETAIL_PATH}/process`;
const REFUND_CANCEL_PATH = `${REFUND_DETAIL_PATH}/cancel`;
const REFUND_ATTACH_PATH = `${REFUND_DETAIL_PATH}/attach`;
const SEARCH_PATH = `${DOMAIN_LANE_BASE}/search`;
const RECEIPT_CREDIT_PATH = `${RECEIPT_DETAIL_PATH}/credit`;
const RECEIPT_RESOLVE_PATH = `${RECEIPT_DETAIL_PATH}/resolve`;
const RECEIPT_REASSIGN_CREDIT_PATH = `${RECEIPT_DETAIL_PATH}/reassign_credit`;
const PAYMENT_METHODS_PATH = `${DOMAIN_LANE_BASE}/payment-methods`;
const PAYMENT_METHOD_DETAIL_PATH = `${PAYMENT_METHODS_PATH}/${ID_SEGMENT}`;
const PAYMENT_METHOD_ATTACH_PATH = `${PAYMENT_METHOD_DETAIL_PATH}/attach`;
const PAYMENT_METHOD_DETACH_PATH = `${PAYMENT_METHOD_DETAIL_PATH}/detach`;
const PAYMENT_METHOD_DEFAULT_PATH = `${PAYMENT_METHOD_DETAIL_PATH}/default`;
const BENEFITS_PATH = `${DOMAIN_LANE_BASE}/benefits`;
const BENEFIT_DETAIL_PATH = `${BENEFITS_PATH}/${ID_SEGMENT}`;
const GITHUB_REPOSITORIES_PATH = `${BENEFITS_PATH}/github-repositories`;
const BENEFIT_PRODUCTS_PATH = `${BENEFIT_DETAIL_PATH}/products`;
const BENEFIT_PRODUCT_DETAIL_PATH = `${BENEFIT_PRODUCTS_PATH}/${ID_SEGMENT}`;
const BENEFIT_GRANTS_PATH = `${DOMAIN_LANE_BASE}/benefit-grants`;
const BENEFIT_GRANT_DETAIL_PATH = `${BENEFIT_GRANTS_PATH}/${ID_SEGMENT}`;
const EVENTS_PATH = `${DOMAIN_LANE_BASE}/events`;
const EVENT_DETAIL_PATH = `${EVENTS_PATH}/${ID_SEGMENT}`;
const WEBHOOKS_PATH = `${DOMAIN_LANE_BASE}/webhooks`;
const WEBHOOK_DETAIL_PATH = `${WEBHOOKS_PATH}/${ID_SEGMENT}`;
const WEBHOOK_ENABLE_PATH = `${WEBHOOK_DETAIL_PATH}/enable`;
const WEBHOOK_ROTATE_SECRET_PATH = `${WEBHOOK_DETAIL_PATH}/rotate_secret`;
const WEBHOOK_SECRET_PATH = `${WEBHOOK_DETAIL_PATH}/secret`;
const WEBHOOK_TEST_PATH = `${WEBHOOK_DETAIL_PATH}/test`;
const WEBHOOK_DELIVERIES_PATH = `${DOMAIN_LANE_BASE}/webhook-deliveries`;
const WEBHOOK_DELIVERY_DETAIL_PATH = `${WEBHOOK_DELIVERIES_PATH}/${ID_SEGMENT}`;
const WEBHOOK_DELIVERY_RETRY_PATH = `${WEBHOOK_DELIVERY_DETAIL_PATH}/retry`;
const PRODUCTS_PATH = `${DOMAIN_LANE_BASE}/products`;
const PRODUCT_DETAIL_PATH = `${PRODUCTS_PATH}/${ID_SEGMENT}`;
const PRODUCT_ARCHIVE_PATH = `${PRODUCT_DETAIL_PATH}/archive`;
const PRODUCT_UNARCHIVE_PATH = `${PRODUCT_DETAIL_PATH}/unarchive`;
const PRICES_PATH = `${DOMAIN_LANE_BASE}/prices`;
const PRICE_DETAIL_PATH = `${PRICES_PATH}/${ID_SEGMENT}`;
const PRICE_ARCHIVE_PATH = `${PRICE_DETAIL_PATH}/archive`;
const METERS_PATH = `${DOMAIN_LANE_BASE}/meters`;
const METER_DETAIL_PATH = `${METERS_PATH}/${ID_SEGMENT}`;
const METER_USAGE_PATH = `${METER_DETAIL_PATH}/usage`;
const USAGE_EVENTS_PATH = `${DOMAIN_LANE_BASE}/usage-events`;
const DISCOUNTS_PATH = `${DOMAIN_LANE_BASE}/discounts`;
const DISCOUNT_DETAIL_PATH = `${DISCOUNTS_PATH}/${ID_SEGMENT}`;
const INVOICES_PATH = `${DOMAIN_LANE_BASE}/invoices`;
const INVOICE_DETAIL_PATH = `${INVOICES_PATH}/${ID_SEGMENT}`;
const INVOICE_FINALIZE_PATH = `${INVOICE_DETAIL_PATH}/finalize`;
const INVOICE_VOID_PATH = `${INVOICE_DETAIL_PATH}/void`;
const INVOICE_MARK_UNCOLLECTIBLE_PATH = `${INVOICE_DETAIL_PATH}/mark_uncollectible`;
const INVOICE_PDF_PATH = `${INVOICE_DETAIL_PATH}/pdf`;
const INVOICE_LINES_PATH = `${INVOICE_DETAIL_PATH}/lines`;
const INVOICE_LINE_DETAIL_PATH = `${INVOICE_LINES_PATH}/${ID_SEGMENT}`;
const CREDIT_NOTES_PATH = `${DOMAIN_LANE_BASE}/credit-notes`;
const CREDIT_NOTE_DETAIL_PATH = `${CREDIT_NOTES_PATH}/${ID_SEGMENT}`;
const CREDIT_NOTE_VOID_PATH = `${CREDIT_NOTE_DETAIL_PATH}/void`;
const CREDIT_NOTE_PDF_PATH = `${CREDIT_NOTE_DETAIL_PATH}/pdf`;
const PAYOUTS_PATH = `${DOMAIN_LANE_BASE}/payouts`;
const PAYOUTS_BALANCE_PATH = `${PAYOUTS_PATH}/balance`;
const PAYOUT_DETAIL_PATH = `${PAYOUTS_PATH}/${ID_SEGMENT}`;
const PAYOUT_PROCESS_PATH = `${PAYOUT_DETAIL_PATH}/process`;
const PAYOUT_CANCEL_PATH = `${PAYOUT_DETAIL_PATH}/cancel`;
const X402_PAYMENTS_PATH = `${DOMAIN_LANE_BASE}/x402-payments`;
const X402_PAYMENT_DETAIL_PATH = `${X402_PAYMENTS_PATH}/${ID_SEGMENT}`;
const X402_PAYMENT_KEEP_PATH = `${X402_PAYMENT_DETAIL_PATH}/keep`;
const SUBSCRIPTIONS_PATH = `${DOMAIN_LANE_BASE}/subscriptions`;
const SUBSCRIPTION_DETAIL_PATH = `${SUBSCRIPTIONS_PATH}/${ID_SEGMENT}`;
const CHECKOUT_SESSIONS_PATH = `${DOMAIN_LANE_BASE}/checkout-sessions`;
const CHECKOUT_SESSION_DETAIL_PATH = `${CHECKOUT_SESSIONS_PATH}/${ID_SEGMENT}`;
const PAYMENT_LINKS_PATH = `${DOMAIN_LANE_BASE}/payment-links`;
const TEST_CLOCKS_PATH = `${DOMAIN_LANE_BASE}/test-clocks`;
const TEST_CLOCK_DETAIL_PATH = `${TEST_CLOCKS_PATH}/${ID_SEGMENT}`;

const failure = (cause: unknown): DomainRouteResult => {
	const domainError = toDomainError(cause);
	return {
		status: DOMAIN_ERROR_STATUS[domainError.code],
		body: { code: domainError.code, message: domainError.message },
	};
};

const answer = async <TResult>(
	read: () => Promise<TResult>,
	status = 200,
): Promise<DomainRouteResult> => {
	try {
		return { status, body: await read() };
	} catch (error) {
		return failure(error);
	}
};

const listing = <TQuery, TResult>(
	decode: (params: URLSearchParams) => z.ZodSafeParseResult<TQuery>,
	url: URL,
	whenEmpty: string,
	read: (query: TQuery) => Promise<TResult>,
): Promise<DomainRouteResult> => {
	const parsed = decode(url.searchParams);
	if (!parsed.success) {
		return Promise.resolve(failure(invalidQuery(parsed.error, whenEmpty)));
	}
	return answer(() => read(parsed.data));
};

const byId = <TResult>(
	base: string,
	url: URL,
	noun: string,
	read: (id: string) => Promise<TResult>,
	action?: string,
	status = 200,
): Promise<DomainRouteResult> => {
	const id = idFrom(base, url.pathname, action);
	if (id === null) {
		return Promise.resolve(
			failure(
				new StudioDomainError(
					"invalid_query",
					`a ${noun} id is required in the path.`,
				),
			),
		);
	}
	return answer(() => read(id), status);
};

const byNested = <TResult>(
	base: string,
	segment: string,
	url: URL,
	required: string,
	read: (parentId: string, childId: string) => Promise<TResult>,
): Promise<DomainRouteResult> => {
	const ids = nestedIdsFrom(base, segment, url.pathname);
	if (ids === null) {
		return Promise.resolve(
			failure(new StudioDomainError("invalid_query", required)),
		);
	}
	return answer(() => read(ids.parentId, ids.childId));
};

const relatedRoute = (lane: DomainLane, key: RelatedKey): DomainRoute => {
	const { parent, segment } = RELATED[key];
	const base = `${DOMAIN_LANE_BASE}/${parent}`;
	return {
		method: "GET",
		op: `related.${key}`,
		path: `${base}/${ID_SEGMENT}/${segment}`,
		handle: (url) => {
			const decoded = decodeRelatedQuery(key, url.searchParams);
			if (!decoded.ok) {
				return Promise.resolve(
					failure(
						new StudioDomainError(
							"invalid_query",
							`${decoded.issue.param}: ${decoded.issue.message}`,
						),
					),
				);
			}
			return byId(
				base,
				url,
				parent,
				(id) => lane.listRelated(key, id, decoded.query),
				segment,
			);
		},
	};
};

const balanceApp = (
	url: URL,
	body: unknown = {},
): AccountBalanceApp | undefined => {
	const apps = url.searchParams.getAll("app");
	const query = balanceInputSchema.safeParse(
		Object.fromEntries(url.searchParams),
	);
	const input = balanceInputSchema.safeParse(body);
	if (
		apps.length > 1 ||
		!query.success ||
		!input.success ||
		(query.data.app && input.data.app && query.data.app !== input.data.app)
	)
		throw new StudioDomainError("invalid_input", "Choose one balance account.");
	return input.data.app ?? query.data.app;
};

export const domainRoutes = (lane: DomainLane): DomainRoute[] => [
	{
		method: "GET",
		op: "overview.read",
		path: `${DOMAIN_LANE_BASE}/overview`,
		handle: () => answer(() => lane.overview()),
	},
	{
		method: "GET",
		op: "money.read",
		path: `${DOMAIN_LANE_BASE}/money`,
		handle: () => answer(() => lane.money()),
	},
	{
		method: "GET",
		op: "counts.read",
		path: COUNTS_PATH,
		handle: (url) =>
			listing(
				decodeListTotalQuery,
				url,
				"the count query could not be parsed.",
				(query) => lane.readListTotal(query),
			),
	},
	{
		method: "GET",
		op: "facets.read",
		path: FACETS_PATH,
		handle: (url) =>
			listing(
				decodeFacetQuery,
				url,
				"the facet query could not be parsed.",
				(query) => lane.readFacetCounts(query),
			),
	},
	{
		method: "GET",
		op: "provider_report.get",
		path: PROVIDER_REPORT_PATH,
		handle: () => answer(() => lane.getProviderReport()),
	},
	{
		method: "GET",
		op: "customers.list",
		path: CUSTOMERS_PATH,
		handle: (url) =>
			listing(
				decodeCustomerListQuery,
				url,
				"the customer query could not be parsed.",
				(query) => lane.listCustomers(query),
			),
	},
	{
		method: "GET",
		op: "customers.get",
		path: CUSTOMER_DETAIL_PATH,
		handle: (url) =>
			byId(CUSTOMERS_PATH, url, "customer", (id) => lane.getCustomer(id)),
	},
	{
		method: "GET",
		op: "customers.state",
		path: CUSTOMER_STATE_PATH,
		handle: (url) =>
			byId(
				CUSTOMERS_PATH,
				url,
				"customer",
				(id) => lane.getCustomerState(id),
				"state",
			),
	},
	{
		method: "GET",
		op: "customers.balance_transactions.list",
		path: CUSTOMER_BALANCE_TRANSACTIONS_PATH,
		handle: (url) => {
			const parsed = decodeCustomerBalanceTransactionListQuery(
				url.searchParams,
			);
			if (!parsed.success) {
				return Promise.resolve(
					failure(
						invalidQuery(
							parsed.error,
							"the balance history query could not be parsed.",
						),
					),
				);
			}
			return byId(
				CUSTOMERS_PATH,
				url,
				"customer",
				(id) => lane.listCustomerBalanceTransactions(id, parsed.data),
				BALANCE_TRANSACTIONS_SEGMENT,
			);
		},
	},
	{
		method: "POST",
		op: "customers.balance_transactions.create",
		path: CUSTOMER_BALANCE_TRANSACTIONS_PATH,
		handle: (url, body) =>
			byId(
				CUSTOMERS_PATH,
				url,
				"customer",
				(id) => lane.createCustomerBalanceTransaction(id, body),
				BALANCE_TRANSACTIONS_SEGMENT,
				201,
			),
	},
	{
		method: "POST",
		op: "customers.create",
		path: CUSTOMERS_PATH,
		handle: (_url, body) => answer(() => lane.createCustomer(body), 201),
	},
	{
		method: "PUT",
		op: "customers.update",
		path: CUSTOMER_DETAIL_PATH,
		handle: (url, body) =>
			byId(CUSTOMERS_PATH, url, "customer", (id) =>
				lane.updateCustomer(id, body),
			),
	},
	{
		method: "DELETE",
		op: "customers.delete",
		path: CUSTOMER_DETAIL_PATH,
		handle: (url) =>
			byId(CUSTOMERS_PATH, url, "customer", (id) => lane.deleteCustomer(id)),
	},
	{
		method: "GET",
		op: "payment_intents.list",
		path: PAYMENT_INTENTS_PATH,
		handle: (url) =>
			listing(
				decodePaymentIntentListQuery,
				url,
				"the payment intent query could not be parsed.",
				(query) => lane.listPaymentIntents(query),
			),
	},
	{
		method: "GET",
		op: "payment_intents.get",
		path: PAYMENT_INTENT_DETAIL_PATH,
		handle: (url) =>
			byId(PAYMENT_INTENTS_PATH, url, "payment intent", (id) =>
				lane.getPaymentIntent(id),
			),
	},
	{
		method: "GET",
		op: "transactions.list",
		path: TRANSACTIONS_PATH,
		handle: (url) =>
			listing(
				decodeTransactionListQuery,
				url,
				"the transaction query could not be parsed.",
				(query) => lane.listTransactions(query),
			),
	},
	{
		method: "GET",
		op: "transactions.get",
		path: TRANSACTION_DETAIL_PATH,
		handle: (url) =>
			byId(TRANSACTIONS_PATH, url, "transaction", (id) =>
				lane.getTransaction(id),
			),
	},
	{
		method: "GET",
		op: "receipts.list",
		path: RECEIPTS_PATH,
		handle: (url) =>
			listing(
				decodeReceiptListQuery,
				url,
				"the receipt query could not be parsed.",
				(query) => lane.listReceipts(query),
			),
	},
	{
		method: "GET",
		op: "receipts.get",
		path: RECEIPT_DETAIL_PATH,
		handle: (url) =>
			byId(RECEIPTS_PATH, url, "receipt", (id) => lane.getReceipt(id)),
	},
	{
		method: "GET",
		op: "refunds.get",
		path: REFUND_DETAIL_PATH,
		handle: (url) =>
			byId(REFUNDS_PATH, url, "refund", (id) => lane.getRefund(id)),
	},
	{
		method: "POST",
		op: "refunds.create",
		path: REFUNDS_PATH,
		handle: (_url, body) => {
			const parsed = refundCreateInputSchema.safeParse(body);
			if (!parsed.success) {
				return Promise.resolve({
					status: 400,
					body: {
						code: "invalid_input",
						message: parsed.error.issues[0]?.message ?? "invalid refund input.",
					},
				});
			}
			return answer(() => lane.createRefund(parsed.data), 201);
		},
	},
	{
		method: "POST",
		op: "refunds.process",
		path: REFUND_PROCESS_PATH,
		handle: (url) =>
			byId(
				REFUNDS_PATH,
				url,
				"refund",
				(id) => lane.processRefund(id),
				"process",
			),
	},
	{
		method: "POST",
		op: "refunds.cancel",
		path: REFUND_CANCEL_PATH,
		handle: (url) =>
			byId(
				REFUNDS_PATH,
				url,
				"refund",
				(id) => lane.cancelRefund(id),
				"cancel",
			),
	},
	{
		method: "POST",
		op: "refunds.attach",
		path: REFUND_ATTACH_PATH,
		handle: (url, body) => {
			const parsed = refundAttachTransactionInputSchema.safeParse(body);
			if (!parsed.success) {
				return Promise.resolve({
					status: 400,
					body: {
						code: "invalid_input",
						message:
							parsed.error.issues[0]?.message ?? "invalid refund attach input.",
					},
				});
			}
			return byId(
				REFUNDS_PATH,
				url,
				"refund",
				(id) => lane.attachRefundTransaction(id, parsed.data),
				"attach",
			);
		},
	},
	{
		method: "POST",
		op: "receipts.credit",
		path: RECEIPT_CREDIT_PATH,
		handle: (url, body) =>
			byId(
				RECEIPTS_PATH,
				url,
				"receipt",
				(id) => lane.creditReceipt(id, body),
				"credit",
			),
	},
	{
		method: "POST",
		op: "receipts.resolve",
		path: RECEIPT_RESOLVE_PATH,
		handle: (url, body) => {
			const parsed = receiptResolveInputSchema.safeParse(body);
			if (!parsed.success) {
				return Promise.resolve({
					status: 400,
					body: {
						code: "invalid_input",
						message:
							parsed.error.issues[0]?.message ??
							"invalid receipt resolve input.",
					},
				});
			}
			return byId(
				RECEIPTS_PATH,
				url,
				"receipt",
				(id) => lane.resolveReceipt(id, parsed.data),
				"resolve",
			);
		},
	},
	{
		method: "POST",
		op: "receipts.reassign_credit",
		path: RECEIPT_REASSIGN_CREDIT_PATH,
		handle: (url, body) => {
			const parsed = receiptReassignCreditInputSchema.safeParse(body);
			if (!parsed.success) {
				return Promise.resolve({
					status: 400,
					body: {
						code: "invalid_input",
						message:
							parsed.error.issues[0]?.message ??
							"invalid receipt reassign_credit input.",
					},
				});
			}
			return byId(
				RECEIPTS_PATH,
				url,
				"receipt",
				(id) => lane.reassignReceiptCredit(id, parsed.data),
				"reassign_credit",
			);
		},
	},
	{
		method: "GET",
		op: "search.correlation",
		path: SEARCH_PATH,
		handle: (url) =>
			listing(
				decodeCorrelationSearchQuery,
				url,
				"the search term could not be parsed.",
				(query) => lane.searchCorrelation(query),
			),
	},
	{
		method: "GET",
		op: "payment_methods.list",
		path: PAYMENT_METHODS_PATH,
		handle: (url) =>
			listing(
				decodePaymentMethodListQuery,
				url,
				"the payment method query could not be parsed.",
				(query) => lane.listPaymentMethods(query),
			),
	},
	{
		method: "GET",
		op: "payment_methods.get",
		path: PAYMENT_METHOD_DETAIL_PATH,
		handle: (url) =>
			byId(PAYMENT_METHODS_PATH, url, "payment method", (id) =>
				lane.getPaymentMethod(id),
			),
	},
	{
		method: "POST",
		op: "payment_methods.create",
		path: PAYMENT_METHODS_PATH,
		handle: (_url, body) => answer(() => lane.createPaymentMethod(body), 201),
	},
	{
		method: "PUT",
		op: "payment_methods.update",
		path: PAYMENT_METHOD_DETAIL_PATH,
		handle: (url, body) =>
			byId(PAYMENT_METHODS_PATH, url, "payment method", (id) =>
				lane.updatePaymentMethod(id, body),
			),
	},
	{
		method: "POST",
		op: "payment_methods.attach",
		path: PAYMENT_METHOD_ATTACH_PATH,
		handle: (url, body) =>
			byId(
				PAYMENT_METHODS_PATH,
				url,
				"payment method",
				(id) => lane.attachPaymentMethod(id, body),
				"attach",
			),
	},
	{
		method: "POST",
		op: "payment_methods.detach",
		path: PAYMENT_METHOD_DETACH_PATH,
		handle: (url) =>
			byId(
				PAYMENT_METHODS_PATH,
				url,
				"payment method",
				(id) => lane.detachPaymentMethod(id),
				"detach",
			),
	},
	{
		method: "POST",
		op: "payment_methods.make_default",
		path: PAYMENT_METHOD_DEFAULT_PATH,
		handle: (url) =>
			byId(
				PAYMENT_METHODS_PATH,
				url,
				"payment method",
				(id) => lane.makeDefaultPaymentMethod(id),
				"default",
			),
	},
	{
		method: "DELETE",
		op: "payment_methods.delete",
		path: PAYMENT_METHOD_DETAIL_PATH,
		handle: (url) =>
			byId(PAYMENT_METHODS_PATH, url, "payment method", (id) =>
				lane.deletePaymentMethod(id),
			),
	},
	{
		method: "GET",
		op: "benefits.list",
		path: BENEFITS_PATH,
		handle: (url) =>
			listing(
				decodeBenefitListQuery,
				url,
				"the benefit query could not be parsed.",
				(query) => lane.listBenefits(query),
			),
	},
	{
		method: "GET",
		op: "benefits.github_repositories",
		path: GITHUB_REPOSITORIES_PATH,
		handle: () => answer(() => lane.listGithubRepositories()),
	},
	{
		method: "GET",
		op: "benefits.get",
		path: BENEFIT_DETAIL_PATH,
		handle: (url) =>
			byId(BENEFITS_PATH, url, "benefit", (id) => lane.getBenefit(id)),
	},
	{
		method: "POST",
		op: "benefits.create",
		path: BENEFITS_PATH,
		handle: (_url, body) => answer(() => lane.createBenefit(body), 201),
	},
	{
		method: "PUT",
		op: "benefits.update",
		path: BENEFIT_DETAIL_PATH,
		handle: (url, body) =>
			byId(BENEFITS_PATH, url, "benefit", (id) => lane.updateBenefit(id, body)),
	},
	{
		method: "DELETE",
		op: "benefits.delete",
		path: BENEFIT_DETAIL_PATH,
		handle: (url) =>
			byId(BENEFITS_PATH, url, "benefit", (id) => lane.deleteBenefit(id)),
	},
	{
		method: "POST",
		op: "benefits.attach_product",
		path: BENEFIT_PRODUCTS_PATH,
		handle: (url, body) =>
			byId(
				BENEFITS_PATH,
				url,
				"benefit",
				(id) => lane.attachBenefitProduct(id, body),
				"products",
			),
	},
	{
		method: "DELETE",
		op: "benefits.detach_product",
		path: BENEFIT_PRODUCT_DETAIL_PATH,
		handle: (url) =>
			byNested(
				BENEFITS_PATH,
				"products",
				url,
				"a benefit id and a product id are required in the path.",
				(benefitId, productId) =>
					lane.detachBenefitProduct(benefitId, productId),
			),
	},
	{
		method: "GET",
		op: "benefit_grants.list",
		path: BENEFIT_GRANTS_PATH,
		handle: (url) =>
			listing(
				decodeBenefitGrantListQuery,
				url,
				"the benefit grant query could not be parsed.",
				(query) => lane.listBenefitGrants(query),
			),
	},
	{
		method: "GET",
		op: "benefit_grants.get",
		path: BENEFIT_GRANT_DETAIL_PATH,
		handle: (url) =>
			byId(BENEFIT_GRANTS_PATH, url, "benefit grant", (id) =>
				lane.getBenefitGrant(id),
			),
	},
	{
		method: "GET",
		op: "events.list",
		path: EVENTS_PATH,
		handle: (url) =>
			listing(
				decodeEventListQuery,
				url,
				"the event query could not be parsed.",
				(query) => lane.listEvents(query),
			),
	},
	{
		method: "GET",
		op: "events.get",
		path: EVENT_DETAIL_PATH,
		handle: (url) => byId(EVENTS_PATH, url, "event", (id) => lane.getEvent(id)),
	},
	{
		method: "GET",
		op: "webhook_endpoints.list",
		path: WEBHOOKS_PATH,
		handle: (url) =>
			listing(
				decodeWebhookEndpointListQuery,
				url,
				"the webhook endpoint query could not be parsed.",
				(query) => lane.listWebhookEndpoints(query),
			),
	},
	{
		method: "GET",
		op: "webhook_endpoints.get",
		path: WEBHOOK_DETAIL_PATH,
		handle: (url) =>
			byId(WEBHOOKS_PATH, url, "webhook endpoint", (id) =>
				lane.getWebhookEndpoint(id),
			),
	},
	{
		method: "POST",
		op: "webhook_endpoints.enable",
		path: WEBHOOK_ENABLE_PATH,
		handle: (url) =>
			byId(
				WEBHOOKS_PATH,
				url,
				"webhook endpoint",
				(id) => lane.enableWebhookEndpoint(id),
				"enable",
			),
	},
	{
		method: "POST",
		op: "webhook_endpoints.rotate_secret",
		path: WEBHOOK_ROTATE_SECRET_PATH,
		handle: (url, body) =>
			byId(
				WEBHOOKS_PATH,
				url,
				"webhook endpoint",
				(id) => lane.rotateWebhookEndpointSecret(id, body),
				"rotate_secret",
			),
	},
	{
		method: "GET",
		op: "webhook_endpoints.reveal_secret",
		path: WEBHOOK_SECRET_PATH,
		handle: (url) =>
			byId(
				WEBHOOKS_PATH,
				url,
				"webhook endpoint",
				(id) => lane.revealWebhookEndpointSecret(id),
				"secret",
			),
	},
	{
		method: "POST",
		op: "webhook_endpoints.send_test",
		path: WEBHOOK_TEST_PATH,
		handle: (url) =>
			byId(
				WEBHOOKS_PATH,
				url,
				"webhook endpoint",
				(id) => lane.sendWebhookEndpointTest(id),
				"test",
			),
	},
	{
		method: "GET",
		op: "webhook_deliveries.list",
		path: WEBHOOK_DELIVERIES_PATH,
		handle: (url) =>
			listing(
				decodeDeliveryListQuery,
				url,
				"the webhook delivery query could not be parsed.",
				(query) => lane.listWebhookDeliveries(query),
			),
	},
	{
		method: "GET",
		op: "webhook_deliveries.get",
		path: WEBHOOK_DELIVERY_DETAIL_PATH,
		handle: (url) =>
			byId(WEBHOOK_DELIVERIES_PATH, url, "webhook delivery", (id) =>
				lane.getWebhookDelivery(id),
			),
	},
	{
		method: "POST",
		op: "webhook_deliveries.retry",
		path: WEBHOOK_DELIVERY_RETRY_PATH,
		handle: (url) =>
			byId(
				WEBHOOK_DELIVERIES_PATH,
				url,
				"webhook delivery",
				(id) => lane.retryWebhookDelivery(id),
				"retry",
			),
	},
	{
		method: "GET",
		op: "products.list",
		path: PRODUCTS_PATH,
		handle: (url) =>
			listing(
				decodeProductListQuery,
				url,
				"the product query could not be parsed.",
				(query) => lane.listProducts(query),
			),
	},
	{
		method: "GET",
		op: "products.get",
		path: PRODUCT_DETAIL_PATH,
		handle: (url) =>
			byId(PRODUCTS_PATH, url, "product", (id) => lane.getProduct(id)),
	},
	{
		method: "POST",
		op: "products.create",
		path: PRODUCTS_PATH,
		handle: (_url, body) => answer(() => lane.createProduct(body), 201),
	},
	{
		method: "PUT",
		op: "products.update",
		path: PRODUCT_DETAIL_PATH,
		handle: (url, body) =>
			byId(PRODUCTS_PATH, url, "product", (id) => lane.updateProduct(id, body)),
	},
	{
		method: "POST",
		op: "products.archive",
		path: PRODUCT_ARCHIVE_PATH,
		handle: (url) =>
			byId(
				PRODUCTS_PATH,
				url,
				"product",
				(id) => lane.archiveProduct(id),
				"archive",
			),
	},
	{
		method: "POST",
		op: "products.update",
		path: PRODUCT_UNARCHIVE_PATH,
		handle: (url) =>
			byId(
				PRODUCTS_PATH,
				url,
				"product",
				(id) => lane.unarchiveProduct(id),
				"unarchive",
			),
	},
	{
		method: "DELETE",
		op: "products.delete",
		path: PRODUCT_DETAIL_PATH,
		handle: (url) =>
			byId(PRODUCTS_PATH, url, "product", (id) => lane.deleteProduct(id)),
	},
	{
		method: "GET",
		op: "prices.list",
		path: PRICES_PATH,
		handle: (url) =>
			listing(
				decodePriceListQuery,
				url,
				"the price query could not be parsed.",
				(query) => lane.listPrices(query),
			),
	},
	{
		method: "GET",
		op: "prices.get",
		path: PRICE_DETAIL_PATH,
		handle: (url) => byId(PRICES_PATH, url, "price", (id) => lane.getPrice(id)),
	},
	{
		method: "POST",
		op: "prices.create",
		path: PRICES_PATH,
		handle: (_url, body) => answer(() => lane.createPrice(body), 201),
	},
	{
		method: "PUT",
		op: "prices.update",
		path: PRICE_DETAIL_PATH,
		handle: (url, body) =>
			byId(PRICES_PATH, url, "price", (id) => lane.updatePrice(id, body)),
	},
	{
		method: "POST",
		op: "prices.archive",
		path: PRICE_ARCHIVE_PATH,
		handle: (url) =>
			byId(PRICES_PATH, url, "price", (id) => lane.archivePrice(id), "archive"),
	},
	{
		method: "GET",
		op: "meters.list",
		path: METERS_PATH,
		handle: (url) =>
			listing(
				decodeMeterListQuery,
				url,
				"the meter query could not be parsed.",
				(query) => lane.listMeters(query),
			),
	},
	{
		method: "GET",
		op: "meters.get",
		path: METER_DETAIL_PATH,
		handle: (url) => byId(METERS_PATH, url, "meter", (id) => lane.getMeter(id)),
	},
	{
		method: "POST",
		op: "meters.create",
		path: METERS_PATH,
		handle: (_url, body) => answer(() => lane.createMeter(body), 201),
	},
	{
		method: "POST",
		op: "meters.update",
		path: METER_DETAIL_PATH,
		handle: (url, body) =>
			byId(METERS_PATH, url, "meter", (id) => lane.updateMeter(id, body)),
	},
	{
		method: "GET",
		op: "meters.usage",
		path: METER_USAGE_PATH,
		handle: (url) => {
			const parsed = decodeMeterUsageQuery(url.searchParams);
			if (!parsed.success) {
				return Promise.resolve(
					failure(
						invalidQuery(parsed.error, "the usage query could not be parsed."),
					),
				);
			}
			return byId(
				METERS_PATH,
				url,
				"meter",
				(id) => lane.getMeterUsage(id, parsed.data),
				"usage",
			);
		},
	},
	{
		method: "GET",
		op: "usage_events.list",
		path: USAGE_EVENTS_PATH,
		handle: (url) =>
			listing(
				decodeUsageEventListQuery,
				url,
				"the usage event query could not be parsed.",
				(query) => lane.listUsageEvents(query),
			),
	},
	{
		method: "POST",
		op: "usage_events.create",
		path: USAGE_EVENTS_PATH,
		handle: (_url, body) => answer(() => lane.createUsageEvent(body), 201),
	},
	{
		method: "GET",
		op: "discounts.list",
		path: DISCOUNTS_PATH,
		handle: (url) =>
			listing(
				decodeDiscountListQuery,
				url,
				"the discount query could not be parsed.",
				(query) => lane.listDiscounts(query),
			),
	},
	{
		method: "GET",
		op: "discounts.get",
		path: DISCOUNT_DETAIL_PATH,
		handle: (url) =>
			byId(DISCOUNTS_PATH, url, "discount", (id) => lane.getDiscount(id)),
	},
	{
		method: "POST",
		op: "discounts.create",
		path: DISCOUNTS_PATH,
		handle: (_url, body) => answer(() => lane.createDiscount(body), 201),
	},
	{
		method: "PUT",
		op: "discounts.update",
		path: DISCOUNT_DETAIL_PATH,
		handle: (url, body) =>
			byId(DISCOUNTS_PATH, url, "discount", (id) =>
				lane.updateDiscount(id, body),
			),
	},
	{
		method: "DELETE",
		op: "discounts.delete",
		path: DISCOUNT_DETAIL_PATH,
		handle: (url) =>
			byId(DISCOUNTS_PATH, url, "discount", (id) => lane.deleteDiscount(id)),
	},
	{
		method: "GET",
		op: "invoices.list",
		path: INVOICES_PATH,
		handle: (url) =>
			listing(
				decodeInvoiceListQuery,
				url,
				"the invoice query could not be parsed.",
				(query) => lane.listInvoices(query),
			),
	},
	{
		method: "GET",
		op: "invoices.get",
		path: INVOICE_DETAIL_PATH,
		handle: (url) =>
			byId(INVOICES_PATH, url, "invoice", (id) => lane.getInvoice(id)),
	},
	{
		method: "GET",
		op: "invoices.email_deliveries",
		path: `${INVOICE_DETAIL_PATH}/email-deliveries`,
		handle: (url) =>
			byId(
				INVOICES_PATH,
				url,
				"invoice",
				(id) => lane.getInvoiceEmailDeliveries(id),
				"email-deliveries",
			),
	},
	{
		method: "POST",
		op: "invoices.create",
		path: INVOICES_PATH,
		handle: (_url, body) => answer(() => lane.createInvoice(body), 201),
	},
	{
		method: "PUT",
		op: "invoices.update",
		path: INVOICE_DETAIL_PATH,
		handle: (url, body) =>
			byId(INVOICES_PATH, url, "invoice", (id) => lane.updateInvoice(id, body)),
	},
	{
		method: "POST",
		op: "invoices.finalize",
		path: INVOICE_FINALIZE_PATH,
		handle: (url) =>
			byId(
				INVOICES_PATH,
				url,
				"invoice",
				(id) => lane.finalizeInvoice(id),
				"finalize",
			),
	},
	{
		method: "POST",
		op: "invoices.void",
		path: INVOICE_VOID_PATH,
		handle: (url) =>
			byId(INVOICES_PATH, url, "invoice", (id) => lane.voidInvoice(id), "void"),
	},
	{
		method: "POST",
		op: "invoices.mark_uncollectible",
		path: INVOICE_MARK_UNCOLLECTIBLE_PATH,
		handle: (url) =>
			byId(
				INVOICES_PATH,
				url,
				"invoice",
				(id) => lane.markInvoiceUncollectible(id),
				"mark_uncollectible",
			),
	},
	{
		method: "GET",
		op: "invoices.pdf",
		path: INVOICE_PDF_PATH,
		handle: (url) =>
			byId(
				INVOICES_PATH,
				url,
				"invoice",
				(id) => lane.getInvoicePdf(id),
				"pdf",
			),
	},
	{
		method: "POST",
		op: "invoice_lines.create",
		path: INVOICE_LINES_PATH,
		handle: (url, body) =>
			byId(
				INVOICES_PATH,
				url,
				"invoice",
				(id) => lane.createInvoiceLine(id, body),
				"lines",
				201,
			),
	},
	{
		method: "PUT",
		op: "invoice_lines.update",
		path: INVOICE_LINE_DETAIL_PATH,
		handle: (url, body) =>
			byNested(
				INVOICES_PATH,
				"lines",
				url,
				"an invoice id and a line id are required in the path.",
				(invoiceId, lineId) => lane.updateInvoiceLine(invoiceId, lineId, body),
			),
	},
	{
		method: "DELETE",
		op: "invoice_lines.delete",
		path: INVOICE_LINE_DETAIL_PATH,
		handle: (url) =>
			byNested(
				INVOICES_PATH,
				"lines",
				url,
				"an invoice id and a line id are required in the path.",
				(invoiceId, lineId) => lane.deleteInvoiceLine(invoiceId, lineId),
			),
	},
	{
		method: "GET",
		op: "credit_notes.list",
		path: CREDIT_NOTES_PATH,
		handle: (url) =>
			listing(
				decodeCreditNoteListQuery,
				url,
				"the credit note query could not be parsed.",
				(query) => lane.listCreditNotes(query),
			),
	},
	{
		method: "GET",
		op: "credit_notes.retrieve",
		path: CREDIT_NOTE_DETAIL_PATH,
		handle: (url) =>
			byId(CREDIT_NOTES_PATH, url, "credit note", (id) =>
				lane.getCreditNote(id),
			),
	},
	{
		method: "POST",
		op: "credit_notes.create",
		path: CREDIT_NOTES_PATH,
		handle: (_url, body) => answer(() => lane.createCreditNote(body), 201),
	},
	{
		method: "POST",
		op: "credit_notes.void",
		path: CREDIT_NOTE_VOID_PATH,
		handle: (url) =>
			byId(
				CREDIT_NOTES_PATH,
				url,
				"credit note",
				(id) => lane.voidCreditNote(id),
				"void",
			),
	},
	{
		method: "GET",
		op: "credit_notes.pdf",
		path: CREDIT_NOTE_PDF_PATH,
		handle: (url) =>
			byId(
				CREDIT_NOTES_PATH,
				url,
				"credit note",
				(id) => lane.getCreditNotePdf(id),
				"pdf",
			),
	},
	{
		method: "GET",
		op: "payouts.balance",
		path: PAYOUTS_BALANCE_PATH,
		handle: (url) => answer(() => lane.getAccountBalance(balanceApp(url))),
	},
	{
		method: "POST",
		op: "payouts.request_balance",
		path: PAYOUTS_BALANCE_PATH,
		handle: (url, body) =>
			answer(() => lane.requestAccountBalance(balanceApp(url, body)), 202),
	},
	{
		method: "GET",
		op: "payouts.list",
		path: PAYOUTS_PATH,
		handle: (url) =>
			listing(
				decodePayoutListQuery,
				url,
				"the payout query could not be parsed.",
				(query) => lane.listPayouts(query),
			),
	},
	{
		method: "GET",
		op: "payouts.retrieve",
		path: PAYOUT_DETAIL_PATH,
		handle: (url) =>
			byId(PAYOUTS_PATH, url, "payout", (id) => lane.getPayout(id)),
	},
	{
		method: "POST",
		op: "payouts.create",
		path: PAYOUTS_PATH,
		handle: (_url, body) => answer(() => lane.createPayout(body), 201),
	},
	{
		method: "POST",
		op: "payouts.process",
		path: PAYOUT_PROCESS_PATH,
		handle: (url) =>
			byId(
				PAYOUTS_PATH,
				url,
				"payout",
				(id) => lane.processPayout(id),
				"process",
			),
	},
	{
		method: "POST",
		op: "payouts.cancel",
		path: PAYOUT_CANCEL_PATH,
		handle: (url) =>
			byId(
				PAYOUTS_PATH,
				url,
				"payout",
				(id) => lane.cancelPayout(id),
				"cancel",
			),
	},
	{
		method: "GET",
		op: "x402_payments.list",
		path: X402_PAYMENTS_PATH,
		handle: (url) =>
			listing(
				decodeX402PaymentListQuery,
				url,
				"the x402 payment query could not be parsed.",
				(query) => lane.listX402Payments(query),
			),
	},
	{
		method: "GET",
		op: "x402_payments.retrieve",
		path: X402_PAYMENT_DETAIL_PATH,
		handle: (url) =>
			byId(X402_PAYMENTS_PATH, url, "x402 payment", (id) =>
				lane.getX402Payment(id),
			),
	},
	{
		method: "POST",
		op: "x402_payments.keep",
		path: X402_PAYMENT_KEEP_PATH,
		handle: (url, body) => {
			const parsed = x402PaymentKeepInputSchema.safeParse(body);
			if (!parsed.success) {
				return Promise.resolve(failure(invalidInput(parsed.error)));
			}
			return byId(
				X402_PAYMENTS_PATH,
				url,
				"x402 payment",
				(id) => lane.keepX402Payment(id, parsed.data),
				"keep",
			);
		},
	},
	{
		method: "GET",
		op: "subscriptions.list",
		path: SUBSCRIPTIONS_PATH,
		handle: (url) =>
			listing(
				decodeSubscriptionListQuery,
				url,
				"the subscription query could not be parsed.",
				(query) => lane.listSubscriptions(query),
			),
	},
	{
		method: "GET",
		op: "subscriptions.get",
		path: SUBSCRIPTION_DETAIL_PATH,
		handle: (url) =>
			byId(SUBSCRIPTIONS_PATH, url, "subscription", (id) =>
				lane.getSubscription(id),
			),
	},
	{
		method: "POST",
		op: "subscriptions.cancel",
		path: `${SUBSCRIPTION_DETAIL_PATH}/cancel`,
		handle: (url, body) =>
			byId(
				SUBSCRIPTIONS_PATH,
				url,
				"subscription",
				(id) => lane.cancelSubscription(id, body),
				"cancel",
			),
	},
	{
		method: "POST",
		op: "subscriptions.keep",
		path: `${SUBSCRIPTION_DETAIL_PATH}/keep`,
		handle: (url) =>
			byId(
				SUBSCRIPTIONS_PATH,
				url,
				"subscription",
				(id) => lane.keepSubscription(id),
				"keep",
			),
	},
	{
		method: "POST",
		op: "subscriptions.billing_threshold",
		path: `${SUBSCRIPTION_DETAIL_PATH}/billing-threshold`,
		handle: (url, body) =>
			byId(
				SUBSCRIPTIONS_PATH,
				url,
				"subscription",
				(id) => lane.setSubscriptionBillingThreshold(id, body),
				"billing-threshold",
			),
	},
	{
		method: "POST",
		op: "subscriptions.pause",
		path: `${SUBSCRIPTION_DETAIL_PATH}/pause`,
		handle: (url, body) =>
			byId(
				SUBSCRIPTIONS_PATH,
				url,
				"subscription",
				(id) => lane.pauseSubscription(id, body),
				"pause",
			),
	},
	{
		method: "POST",
		op: "subscriptions.resume",
		path: `${SUBSCRIPTION_DETAIL_PATH}/resume`,
		handle: (url, body) =>
			byId(
				SUBSCRIPTIONS_PATH,
				url,
				"subscription",
				(id) => lane.resumeSubscription(id, body),
				"resume",
			),
	},
	{
		method: "POST",
		op: "subscriptions.cancel_change",
		path: `${SUBSCRIPTION_DETAIL_PATH}/cancel_change`,
		handle: (url, body) =>
			byId(
				SUBSCRIPTIONS_PATH,
				url,
				"subscription",
				(id) => lane.cancelSubscriptionChange(id, body),
				"cancel_change",
			),
	},
	{
		method: "GET",
		op: "checkout_sessions.list",
		path: CHECKOUT_SESSIONS_PATH,
		handle: (url) =>
			listing(
				decodeCheckoutSessionListQuery,
				url,
				"the checkout session query could not be parsed.",
				(query) => lane.listCheckoutSessions(query),
			),
	},
	{
		method: "GET",
		op: "checkout_sessions.get",
		path: CHECKOUT_SESSION_DETAIL_PATH,
		handle: (url) =>
			byId(CHECKOUT_SESSIONS_PATH, url, "checkout session", (id) =>
				lane.getCheckoutSession(id),
			),
	},
	{
		method: "POST",
		op: "checkout_sessions.create",
		path: CHECKOUT_SESSIONS_PATH,
		handle: (_url, body) => answer(() => lane.createCheckoutSession(body), 201),
	},
	{
		method: "POST",
		op: "checkout_sessions.expire",
		path: `${CHECKOUT_SESSION_DETAIL_PATH}/expire`,
		handle: (url) =>
			byId(
				CHECKOUT_SESSIONS_PATH,
				url,
				"checkout session",
				(id) => lane.expireCheckoutSession(id),
				"expire",
			),
	},
	{
		method: "GET",
		op: "payment_links.list",
		path: PAYMENT_LINKS_PATH,
		handle: (url) =>
			listing(
				decodePaymentLinkListQuery,
				url,
				"the payment link query could not be parsed.",
				(query) => lane.listPaymentLinks(query),
			),
	},
	{
		method: "GET",
		op: "test_clocks.list",
		path: TEST_CLOCKS_PATH,
		handle: (url) =>
			listing(
				decodeTestClockListQuery,
				url,
				"the test clock query could not be parsed.",
				(query) => lane.listTestClocks(query),
			),
	},
	{
		method: "GET",
		op: "test_clocks.retrieve",
		path: TEST_CLOCK_DETAIL_PATH,
		handle: (url) =>
			byId(TEST_CLOCKS_PATH, url, "test clock", (id) => lane.getTestClock(id)),
	},
	{
		method: "POST",
		op: "test_clocks.create",
		path: TEST_CLOCKS_PATH,
		handle: (_url, body) => answer(() => lane.createTestClock(body), 201),
	},
	{
		method: "POST",
		op: "test_clocks.advance",
		path: `${TEST_CLOCK_DETAIL_PATH}/advance`,
		handle: (url, body) =>
			byId(
				TEST_CLOCKS_PATH,
				url,
				"test clock",
				(id) => lane.advanceTestClock(id, body),
				"advance",
			),
	},
	{
		method: "DELETE",
		op: "test_clocks.delete",
		path: TEST_CLOCK_DETAIL_PATH,
		handle: (url) =>
			byId(TEST_CLOCKS_PATH, url, "test clock", (id) =>
				lane.deleteTestClock(id),
			),
	},
	...relatedKeys.map((key) => relatedRoute(lane, key)),
];

const idFrom = (
	base: string,
	pathname: string,
	action?: string,
): string | null => {
	const prefix = `${base}/`;
	const suffix = action === undefined ? "" : `/${action}`;
	if (!pathname.startsWith(prefix) || !pathname.endsWith(suffix)) return null;
	const rest = pathname.slice(prefix.length, pathname.length - suffix.length);
	if (rest === "" || rest.includes("/")) return null;
	return decodeURIComponent(rest);
};

const nestedIdsFrom = (
	base: string,
	segment: string,
	pathname: string,
): { parentId: string; childId: string } | null => {
	const prefix = `${base}/`;
	if (!pathname.startsWith(prefix)) return null;
	const [parentId, middle, childId, ...rest] = pathname
		.slice(prefix.length)
		.split("/");
	if (
		parentId === undefined ||
		parentId === "" ||
		middle !== segment ||
		childId === undefined ||
		childId === "" ||
		rest.length > 0
	) {
		return null;
	}
	return {
		parentId: decodeURIComponent(parentId),
		childId: decodeURIComponent(childId),
	};
};

const pathMatches = (route: DomainRoute, url: URL): boolean => {
	const want = route.path.split("/");
	const got = url.pathname.split("/");
	if (want.length !== got.length) return false;
	return want.every((segment, index) =>
		segment === ID_SEGMENT ? got[index] !== "" : segment === got[index],
	);
};

export const matchDomainRoute = (
	routes: DomainRoute[],
	url: URL,
	method: string,
): DomainMatch => {
	const onPath = routes.filter((route) => pathMatches(route, url));
	if (onPath.length === 0) return { ok: false, reason: "unknown_route" };

	const route = onPath.find((candidate) => candidate.method === method);
	if (route !== undefined) return { ok: true, route };

	return {
		ok: false,
		reason: "method_not_allowed",
		allow: onPath.map((candidate) => candidate.method),
	};
};
