import type * as z from "zod";

import {
	accountBalanceRequestedSchema,
	accountBalanceSnapshotSchema,
	benefitDeletedSchema,
	benefitDetailSchema,
	benefitGrantDetailSchema,
	benefitGrantListSchema,
	benefitListSchema,
	checkoutSessionDetailSchema,
	checkoutSessionListSchema,
	checkoutSessionSummarySchema,
	creditNoteDetailSchema,
	creditNoteListSchema,
	customerBalanceTransactionListSchema,
	customerBalanceTransactionSchema,
	customerDeletedSchema,
	customerDetailSchema,
	customerListSchema,
	customerStateSchema,
	customerSummarySchema,
	deliveryListSchema,
	deliverySummarySchema,
	discountDeletedSchema,
	discountDetailSchema,
	discountListSchema,
	discountSummarySchema,
	DOMAIN_LANE_BASE,
	domainErrorSchema,
	domainOverviewSchema,
	encodeBenefitGrantListQuery,
	encodeBenefitListQuery,
	encodeCheckoutSessionListQuery,
	encodeCreditNoteListQuery,
	encodeCustomerBalanceTransactionListQuery,
	encodeCustomerListQuery,
	encodeDeliveryListQuery,
	encodeDiscountListQuery,
	encodeEventListQuery,
	encodeInvoiceListQuery,
	encodeMeterListQuery,
	encodeTestClockListQuery,
	encodeMeterUsageQuery,
	encodePaymentIntentListQuery,
	encodePaymentLinkListQuery,
	encodePaymentMethodListQuery,
	encodePayoutListQuery,
	encodeX402PaymentListQuery,
	encodePriceListQuery,
	encodeProductListQuery,
	encodeProviderCallbackListQuery,
	encodeReceiptListQuery,
	encodeInflowReconciliationQuery,
	encodeReportQuery,
	encodeSubscriptionListQuery,
	encodeTransactionListQuery,
	encodeUsageEventListQuery,
	encodeWebhookEndpointListQuery,
	githubRepositoryListSchema,
	eventDetailSchema,
	eventListSchema,
	inflowReconciliationSchema,
	invoiceDetailSchema,
	invoiceLineDeletedSchema,
	invoiceLineSchema,
	invoiceListSchema,
	invoiceSummarySchema,
	meterDetailSchema,
	meterListSchema,
	meterSummarySchema,
	meterUsageSchema,
	mrrReportSchema,
	paymentIntentDetailSchema,
	paymentIntentListSchema,
	paymentLinkListSchema,
	paymentMethodDeletedSchema,
	paymentMethodDetailSchema,
	paymentMethodListSchema,
	payoutDetailSchema,
	payoutListSchema,
	x402FacilitatorViewSchema,
	x402PaymentDetailSchema,
	x402PaymentListSchema,
	priceArchivedSchema,
	priceCreateResultSchema,
	priceDetailSchema,
	priceListSchema,
	priceSummarySchema,
	productDeletedSchema,
	productDetailSchema,
	productListSchema,
	productSummarySchema,
	correlationSearchSchema,
	providerCallbackDetailSchema,
	providerCallbackListSchema,
	providersReportSchema,
	receiptDetailSchema,
	refundDetailSchema,
	receiptListSchema,
	revenueReportSchema,
	subscriptionCancelResultSchema,
	subscriptionDetailSchema,
	subscriptionListSchema,
	subscriptionSummarySchema,
	testClockDeletedSchema,
	testClockDetailSchema,
	testClockListSchema,
	testClockSummarySchema,
	transactionDetailSchema,
	transactionListSchema,
	usageEventListSchema,
	usageEventSummarySchema,
	webhookDeliveryDetailSchema,
	webhookEndpointDetailSchema,
	webhookEndpointFullSchema,
	webhookEndpointListSchema,
	webhookEndpointSecretRotationSchema,
	webhookEndpointSecretSchema,
} from "../../../src/lanes/domain/contract";
import type {
	AccountBalanceRequested,
	AccountBalanceSnapshot,
	BenefitCreateInput,
	BenefitDeleted,
	BenefitDetail,
	BenefitGrantDetail,
	BenefitGrantList,
	BenefitGrantListQueryInput,
	BenefitList,
	BenefitListQueryInput,
	BenefitProductAttachInput,
	BenefitUpdateInput,
	CheckoutSessionCreateInput,
	CreditNoteCreateInput,
	CreditNoteDetail,
	CreditNoteList,
	CreditNoteListQueryInput,
	CustomerBalanceTransaction,
	CustomerBalanceTransactionCreateInput,
	CustomerBalanceTransactionList,
	CustomerBalanceTransactionListQueryInput,
	CheckoutSessionDetail,
	CheckoutSessionList,
	CheckoutSessionListQueryInput,
	CheckoutSessionSummary,
	PaymentLinkList,
	PaymentLinkListQueryInput,
	CustomerCreateInput,
	CustomerDeleted,
	CustomerDetail,
	CustomerList,
	CustomerListQueryInput,
	CustomerState,
	CustomerSummary,
	CustomerUpdateInput,
	DeliveryList,
	DeliveryListQueryInput,
	DeliverySummary,
	DiscountCreateInputDraft,
	DiscountDeleted,
	DiscountDetail,
	DiscountList,
	DiscountListQueryInput,
	DiscountSummary,
	DiscountUpdateInput,
	DomainErrorCode,
	DomainOverview,
	EventDetail,
	EventList,
	EventListQueryInput,
	GithubRepositoryList,
	InvoiceCreateInputDraft,
	InvoiceDetail,
	InvoiceLine,
	InvoiceLineCreateInputDraft,
	InvoiceLineDeleted,
	InvoiceLineUpdateInput,
	InvoiceList,
	InvoiceListQueryInput,
	InvoiceSummary,
	InvoiceUpdateInput,
	MeterCreateInput,
	MeterDetail,
	MeterList,
	MeterListQueryInput,
	MeterSummary,
	MeterUpdateInput,
	MeterUsage,
	MeterUsageQuery,
	MrrReport,
	PaymentIntentDetail,
	PaymentIntentList,
	PaymentIntentListQueryInput,
	PaymentMethodAttachInput,
	PaymentMethodCreateInput,
	PaymentMethodDeleted,
	PaymentMethodDetail,
	PaymentMethodList,
	PaymentMethodListQueryInput,
	PaymentMethodUpdateInput,
	PayoutCreateInput,
	PayoutDetail,
	PayoutList,
	PayoutListQueryInput,
	X402FacilitatorView,
	X402PaymentDetail,
	X402PaymentKeepInput,
	X402PaymentList,
	X402PaymentListQueryInput,
	PriceArchived,
	PriceCreateInputDraft,
	PriceCreateResult,
	PriceDetail,
	PriceList,
	PriceListQueryInput,
	PriceSummary,
	PriceUpdateInput,
	ProductCreateInput,
	ProductDeleted,
	ProductDetail,
	ProductList,
	ProductListQueryInput,
	ProductSummary,
	ProductUpdateInput,
	CorrelationSearch,
	ProviderCallbackDetail,
	ProviderCallbackList,
	ProviderCallbackListQueryInput,
	ProvidersReportView,
	ReceiptCreditInput,
	ReceiptDetail,
	ReceiptReassignCreditInput,
	ReceiptResolveInput,
	RefundAttachTransactionInput,
	RefundCreateInput,
	RefundDetail,
	ReceiptList,
	ReceiptListQueryInput,
	ReportQueryInput,
	InflowReconciliation,
	InflowReconciliationQueryInput,
	RevenueReport,
	SubscriptionCancelInput,
	SubscriptionCancelResult,
	SubscriptionDetail,
	SubscriptionList,
	SubscriptionListQueryInput,
	SubscriptionBillingThresholdInput,
	SubscriptionCancelChangeInput,
	SubscriptionPauseInput,
	SubscriptionResumeInput,
	SubscriptionSummary,
	TestClockAdvanceInput,
	TestClockCreateInput,
	TestClockDeleted,
	TestClockDetail,
	TestClockList,
	TestClockListQueryInput,
	TestClockSummary,
	TransactionDetail,
	TransactionList,
	TransactionListQueryInput,
	UsageEventCreateInput,
	UsageEventList,
	UsageEventListQueryInput,
	UsageEventSummary,
	WebhookDeliveryDetail,
	WebhookEndpointDetail,
	WebhookEndpointFull,
	WebhookEndpointList,
	WebhookEndpointListQueryInput,
	WebhookEndpointRotateSecretInput,
	WebhookEndpointSecret,
	WebhookEndpointSecretRotation,
} from "../../../src/lanes/domain/contract";
import {
	relatedPageSchemaFor,
	relatedPath,
} from "../../../src/lanes/domain/related/contract";
import type {
	RelatedKey,
	RelatedPage,
} from "../../../src/lanes/domain/related/contract";
import { ConnectorError, readConnectorBody } from "./connector";
import type { ConnectorClient } from "./connector";
import type { Pairing } from "./pairing";
import { encodeRelatedWireQuery } from "./related-table-state";
import type { RelatedWireQuery } from "./related-table-state";

export class DomainLaneError extends Error {
	readonly code: DomainErrorCode;
	readonly status: number;

	constructor(code: DomainErrorCode, message: string, status: number) {
		super(message);
		this.name = "DomainLaneError";
		this.code = code;
		this.status = status;
	}
}

export type InvoicePdf = { filename: string; blob: Blob };

const PDF_FILENAME = /filename="([^"]+)"/;

export type DomainClient = {
	id: string;
	fetchOverview(signal?: AbortSignal): Promise<DomainOverview>;
	getProviderReport(signal?: AbortSignal): Promise<ProvidersReportView>;
	getX402Facilitator(signal?: AbortSignal): Promise<X402FacilitatorView>;
	listX402Payments(
		query: X402PaymentListQueryInput,
		signal?: AbortSignal,
	): Promise<X402PaymentList>;
	getX402Payment(id: string, signal?: AbortSignal): Promise<X402PaymentDetail>;
	keepX402Payment(
		id: string,
		input: X402PaymentKeepInput,
		signal?: AbortSignal,
	): Promise<X402PaymentDetail>;
	getMrrReport(
		query: ReportQueryInput,
		signal?: AbortSignal,
	): Promise<MrrReport>;
	getRevenueReport(
		query: ReportQueryInput,
		signal?: AbortSignal,
	): Promise<RevenueReport>;
	getInflowReconciliation(
		query: InflowReconciliationQueryInput,
		signal?: AbortSignal,
	): Promise<InflowReconciliation>;
	fetchCustomers(
		query: CustomerListQueryInput,
		signal?: AbortSignal,
	): Promise<CustomerList>;
	fetchCustomer(id: string, signal?: AbortSignal): Promise<CustomerDetail>;
	fetchCustomerState(id: string, signal?: AbortSignal): Promise<CustomerState>;
	createCustomer(
		input: CustomerCreateInput,
		signal?: AbortSignal,
	): Promise<CustomerSummary>;
	updateCustomer(
		id: string,
		input: CustomerUpdateInput,
		signal?: AbortSignal,
	): Promise<CustomerSummary>;
	deleteCustomer(id: string, signal?: AbortSignal): Promise<CustomerDeleted>;
	listCustomerBalanceTransactions(
		customerId: string,
		query: CustomerBalanceTransactionListQueryInput,
		signal?: AbortSignal,
	): Promise<CustomerBalanceTransactionList>;
	createCustomerBalanceTransaction(
		customerId: string,
		input: CustomerBalanceTransactionCreateInput,
		signal?: AbortSignal,
	): Promise<CustomerBalanceTransaction>;
	listPaymentIntents(
		query: PaymentIntentListQueryInput,
		signal?: AbortSignal,
	): Promise<PaymentIntentList>;
	getPaymentIntent(
		id: string,
		signal?: AbortSignal,
	): Promise<PaymentIntentDetail>;
	listTransactions(
		query: TransactionListQueryInput,
		signal?: AbortSignal,
	): Promise<TransactionList>;
	getTransaction(id: string, signal?: AbortSignal): Promise<TransactionDetail>;
	listReceipts(
		query: ReceiptListQueryInput,
		signal?: AbortSignal,
	): Promise<ReceiptList>;
	getReceipt(id: string, signal?: AbortSignal): Promise<ReceiptDetail>;
	getRefund(id: string, signal?: AbortSignal): Promise<RefundDetail>;
	createRefund(
		input: RefundCreateInput,
		signal?: AbortSignal,
	): Promise<RefundDetail>;
	processRefund(id: string, signal?: AbortSignal): Promise<RefundDetail>;
	cancelRefund(id: string, signal?: AbortSignal): Promise<RefundDetail>;
	attachRefundTransaction(
		id: string,
		input: RefundAttachTransactionInput,
		signal?: AbortSignal,
	): Promise<RefundDetail>;
	listProviderCallbacks(
		query: ProviderCallbackListQueryInput,
		signal?: AbortSignal,
	): Promise<ProviderCallbackList>;
	getProviderCallback(
		id: string,
		signal?: AbortSignal,
	): Promise<ProviderCallbackDetail>;
	searchCorrelation(
		term: string,
		signal?: AbortSignal,
	): Promise<CorrelationSearch>;
	creditReceipt(
		id: string,
		input: ReceiptCreditInput,
		signal?: AbortSignal,
	): Promise<ReceiptDetail>;
	resolveReceipt(
		id: string,
		input: ReceiptResolveInput,
		signal?: AbortSignal,
	): Promise<ReceiptDetail>;
	reassignReceiptCredit(
		id: string,
		input: ReceiptReassignCreditInput,
		signal?: AbortSignal,
	): Promise<ReceiptDetail>;
	listPaymentMethods(
		query: PaymentMethodListQueryInput,
		signal?: AbortSignal,
	): Promise<PaymentMethodList>;
	getPaymentMethod(
		id: string,
		signal?: AbortSignal,
	): Promise<PaymentMethodDetail>;
	createPaymentMethod(
		input: PaymentMethodCreateInput,
		signal?: AbortSignal,
	): Promise<PaymentMethodDetail>;
	updatePaymentMethod(
		id: string,
		patch: PaymentMethodUpdateInput,
		signal?: AbortSignal,
	): Promise<PaymentMethodDetail>;
	attachPaymentMethod(
		id: string,
		input: PaymentMethodAttachInput,
		signal?: AbortSignal,
	): Promise<PaymentMethodDetail>;
	detachPaymentMethod(
		id: string,
		signal?: AbortSignal,
	): Promise<PaymentMethodDetail>;
	makeDefaultPaymentMethod(
		id: string,
		signal?: AbortSignal,
	): Promise<PaymentMethodDetail>;
	deletePaymentMethod(
		id: string,
		signal?: AbortSignal,
	): Promise<PaymentMethodDeleted>;
	listBenefits(
		query: BenefitListQueryInput,
		signal?: AbortSignal,
	): Promise<BenefitList>;
	getBenefit(id: string, signal?: AbortSignal): Promise<BenefitDetail>;
	listGithubRepositories(signal?: AbortSignal): Promise<GithubRepositoryList>;
	createBenefit(
		input: BenefitCreateInput,
		signal?: AbortSignal,
	): Promise<BenefitDetail>;
	updateBenefit(
		id: string,
		patch: BenefitUpdateInput,
		signal?: AbortSignal,
	): Promise<BenefitDetail>;
	deleteBenefit(id: string, signal?: AbortSignal): Promise<BenefitDeleted>;
	attachBenefitProduct(
		id: string,
		input: BenefitProductAttachInput,
		signal?: AbortSignal,
	): Promise<BenefitDetail>;
	detachBenefitProduct(
		id: string,
		productId: string,
		signal?: AbortSignal,
	): Promise<BenefitDetail>;
	listBenefitGrants(
		query: BenefitGrantListQueryInput,
		signal?: AbortSignal,
	): Promise<BenefitGrantList>;
	getBenefitGrant(
		id: string,
		signal?: AbortSignal,
	): Promise<BenefitGrantDetail>;
	listEvents(
		query: EventListQueryInput,
		signal?: AbortSignal,
	): Promise<EventList>;
	getEvent(id: string, signal?: AbortSignal): Promise<EventDetail>;
	listWebhookEndpoints(
		query: WebhookEndpointListQueryInput,
		signal?: AbortSignal,
	): Promise<WebhookEndpointList>;
	getWebhookEndpoint(
		id: string,
		signal?: AbortSignal,
	): Promise<WebhookEndpointDetail>;
	enableWebhookEndpoint(
		id: string,
		signal?: AbortSignal,
	): Promise<WebhookEndpointFull>;
	rotateWebhookEndpointSecret(
		id: string,
		input: WebhookEndpointRotateSecretInput,
		signal?: AbortSignal,
	): Promise<WebhookEndpointSecretRotation>;
	revealWebhookEndpointSecret(
		id: string,
		signal?: AbortSignal,
	): Promise<WebhookEndpointSecret>;
	listWebhookDeliveries(
		query: DeliveryListQueryInput,
		signal?: AbortSignal,
	): Promise<DeliveryList>;
	getWebhookDelivery(
		id: string,
		signal?: AbortSignal,
	): Promise<WebhookDeliveryDetail>;
	sendWebhookEndpointTest(
		id: string,
		signal?: AbortSignal,
	): Promise<DeliverySummary>;
	retryWebhookDelivery(
		id: string,
		signal?: AbortSignal,
	): Promise<DeliverySummary>;
	listProducts(
		query: ProductListQueryInput,
		signal?: AbortSignal,
	): Promise<ProductList>;
	getProduct(id: string, signal?: AbortSignal): Promise<ProductDetail>;
	createProduct(
		input: ProductCreateInput,
		signal?: AbortSignal,
	): Promise<ProductSummary>;
	updateProduct(
		id: string,
		patch: ProductUpdateInput,
		signal?: AbortSignal,
	): Promise<ProductSummary>;
	archiveProduct(id: string, signal?: AbortSignal): Promise<ProductSummary>;
	unarchiveProduct(id: string, signal?: AbortSignal): Promise<ProductSummary>;
	deleteProduct(id: string, signal?: AbortSignal): Promise<ProductDeleted>;
	listPrices(
		query: PriceListQueryInput,
		signal?: AbortSignal,
	): Promise<PriceList>;
	getPrice(id: string, signal?: AbortSignal): Promise<PriceDetail>;
	createPrice(
		input: PriceCreateInputDraft,
		signal?: AbortSignal,
	): Promise<PriceCreateResult>;
	updatePrice(
		id: string,
		patch: PriceUpdateInput,
		signal?: AbortSignal,
	): Promise<PriceSummary>;
	archivePrice(id: string, signal?: AbortSignal): Promise<PriceArchived>;
	listMeters(
		query: MeterListQueryInput,
		signal?: AbortSignal,
	): Promise<MeterList>;
	listDiscounts(
		query: DiscountListQueryInput,
		signal?: AbortSignal,
	): Promise<DiscountList>;
	getDiscount(id: string, signal?: AbortSignal): Promise<DiscountDetail>;
	createDiscount(
		input: DiscountCreateInputDraft,
		signal?: AbortSignal,
	): Promise<DiscountSummary>;
	updateDiscount(
		id: string,
		patch: DiscountUpdateInput,
		signal?: AbortSignal,
	): Promise<DiscountSummary>;
	deleteDiscount(id: string, signal?: AbortSignal): Promise<DiscountDeleted>;
	listInvoices(
		query: InvoiceListQueryInput,
		signal?: AbortSignal,
	): Promise<InvoiceList>;
	getInvoice(id: string, signal?: AbortSignal): Promise<InvoiceDetail>;
	getInvoicePdf(id: string, signal?: AbortSignal): Promise<InvoicePdf>;
	createInvoice(
		input: InvoiceCreateInputDraft,
		signal?: AbortSignal,
	): Promise<InvoiceSummary>;
	updateInvoice(
		id: string,
		patch: InvoiceUpdateInput,
		signal?: AbortSignal,
	): Promise<InvoiceSummary>;
	finalizeInvoice(id: string, signal?: AbortSignal): Promise<InvoiceSummary>;
	voidInvoice(id: string, signal?: AbortSignal): Promise<InvoiceSummary>;
	markInvoiceUncollectible(
		id: string,
		signal?: AbortSignal,
	): Promise<InvoiceSummary>;
	createInvoiceLine(
		invoiceId: string,
		input: InvoiceLineCreateInputDraft,
		signal?: AbortSignal,
	): Promise<InvoiceLine>;
	updateInvoiceLine(
		invoiceId: string,
		lineId: string,
		patch: InvoiceLineUpdateInput,
		signal?: AbortSignal,
	): Promise<InvoiceLine>;
	deleteInvoiceLine(
		invoiceId: string,
		lineId: string,
		signal?: AbortSignal,
	): Promise<InvoiceLineDeleted>;
	listCreditNotes(
		query: CreditNoteListQueryInput,
		signal?: AbortSignal,
	): Promise<CreditNoteList>;
	getCreditNote(id: string, signal?: AbortSignal): Promise<CreditNoteDetail>;
	createCreditNote(
		input: CreditNoteCreateInput,
		signal?: AbortSignal,
	): Promise<CreditNoteDetail>;
	voidCreditNote(id: string, signal?: AbortSignal): Promise<CreditNoteDetail>;
	getCreditNotePdf(id: string, signal?: AbortSignal): Promise<InvoicePdf>;
	listPayouts(
		query: PayoutListQueryInput,
		signal?: AbortSignal,
	): Promise<PayoutList>;
	getPayout(id: string, signal?: AbortSignal): Promise<PayoutDetail>;
	createPayout(
		input: PayoutCreateInput,
		signal?: AbortSignal,
	): Promise<PayoutDetail>;
	processPayout(id: string, signal?: AbortSignal): Promise<PayoutDetail>;
	cancelPayout(id: string, signal?: AbortSignal): Promise<PayoutDetail>;
	getAccountBalance(signal?: AbortSignal): Promise<AccountBalanceSnapshot>;
	requestAccountBalance(signal?: AbortSignal): Promise<AccountBalanceRequested>;
	listSubscriptions(
		query: SubscriptionListQueryInput,
		signal?: AbortSignal,
	): Promise<SubscriptionList>;
	getSubscription(
		id: string,
		signal?: AbortSignal,
	): Promise<SubscriptionDetail>;
	cancelSubscription(
		id: string,
		input: SubscriptionCancelInput,
		signal?: AbortSignal,
	): Promise<SubscriptionCancelResult>;
	keepSubscription(
		id: string,
		signal?: AbortSignal,
	): Promise<SubscriptionSummary>;
	setSubscriptionBillingThreshold(
		id: string,
		input: SubscriptionBillingThresholdInput,
		signal?: AbortSignal,
	): Promise<SubscriptionSummary>;
	pauseSubscription(
		id: string,
		input: SubscriptionPauseInput,
		signal?: AbortSignal,
	): Promise<SubscriptionSummary>;
	cancelSubscriptionChange(
		id: string,
		input: SubscriptionCancelChangeInput,
		signal?: AbortSignal,
	): Promise<SubscriptionSummary>;
	resumeSubscription(
		id: string,
		input: SubscriptionResumeInput,
		signal?: AbortSignal,
	): Promise<SubscriptionSummary>;
	listCheckoutSessions(
		query: CheckoutSessionListQueryInput,
		signal?: AbortSignal,
	): Promise<CheckoutSessionList>;
	getCheckoutSession(
		id: string,
		signal?: AbortSignal,
	): Promise<CheckoutSessionDetail>;
	createCheckoutSession(
		input: CheckoutSessionCreateInput,
		signal?: AbortSignal,
	): Promise<CheckoutSessionSummary>;
	expireCheckoutSession(
		id: string,
		signal?: AbortSignal,
	): Promise<CheckoutSessionSummary>;
	listPaymentLinks(
		query: PaymentLinkListQueryInput,
		signal?: AbortSignal,
	): Promise<PaymentLinkList>;
	getMeter(id: string, signal?: AbortSignal): Promise<MeterDetail>;
	createMeter(
		input: MeterCreateInput,
		signal?: AbortSignal,
	): Promise<MeterSummary>;
	updateMeter(
		id: string,
		input: MeterUpdateInput,
		signal?: AbortSignal,
	): Promise<MeterSummary>;
	getMeterUsage(
		id: string,
		query: MeterUsageQuery,
		signal?: AbortSignal,
	): Promise<MeterUsage>;
	listUsageEvents(
		query: UsageEventListQueryInput,
		signal?: AbortSignal,
	): Promise<UsageEventList>;
	createUsageEvent(
		input: UsageEventCreateInput,
		signal?: AbortSignal,
	): Promise<UsageEventSummary>;
	listTestClocks(
		query: TestClockListQueryInput,
		signal?: AbortSignal,
	): Promise<TestClockList>;
	getTestClock(id: string, signal?: AbortSignal): Promise<TestClockDetail>;
	createTestClock(
		input: TestClockCreateInput,
		signal?: AbortSignal,
	): Promise<TestClockSummary>;
	advanceTestClock(
		id: string,
		input: TestClockAdvanceInput,
		signal?: AbortSignal,
	): Promise<TestClockSummary>;
	deleteTestClock(id: string, signal?: AbortSignal): Promise<TestClockDeleted>;
	fetchRelated<K extends RelatedKey>(
		key: K,
		parentId: string,
		query: RelatedWireQuery,
		signal?: AbortSignal,
	): Promise<RelatedPage<K>>;
};

export const createDomainClient = (
	client: ConnectorClient,
	pairing: Pairing,
): DomainClient => {
	const laneError = async (
		response: Response,
		path: string,
	): Promise<never> => {
		let body: unknown = null;
		try {
			body = await response.json();
		} catch {}
		const parsed = domainErrorSchema.safeParse(body);
		if (parsed.success) {
			throw new DomainLaneError(
				parsed.data.code,
				parsed.data.message,
				response.status,
			);
		}
		if (response.status === 403) {
			throw new ConnectorError(
				"forbidden",
				"The connector rejected this page's origin.",
				403,
			);
		}
		throw new ConnectorError(
			"protocol",
			`Connector returned ${response.status} for ${path}.`,
			response.status,
		);
	};

	type Write = { method: "POST" | "PUT" | "DELETE"; body?: unknown };

	const send = async (
		path: string,
		signal: AbortSignal | undefined,
		write?: Write,
	): Promise<Response> => {
		const headers: Record<string, string> = {
			"x-studio-token": pairing.token,
		};
		if (write?.body !== undefined) headers["content-type"] = "application/json";

		let response: Response;
		try {
			response = await fetch(`${client.baseUrl}${path}`, {
				method: write?.method ?? "GET",
				headers,
				body:
					write?.body === undefined ? undefined : JSON.stringify(write.body),
				signal,
			});
		} catch (error) {
			if (error instanceof DOMException && error.name === "AbortError")
				throw error;
			throw new ConnectorError(
				"unreachable",
				`No connector answered at ${client.target}.`,
			);
		}

		if (import.meta.env.DEV && response.status === 599) {
			throw new ConnectorError(
				"unreachable",
				`No connector answered at ${client.target}.`,
			);
		}
		if (response.status === 401) {
			throw new ConnectorError(
				"unauthorized",
				"The connector rejected the pairing token.",
				401,
			);
		}
		if (!response.ok) return laneError(response, path);
		return response;
	};

	const request = async <T>(
		path: string,
		schema: z.ZodType<T>,
		signal: AbortSignal | undefined,
		write?: Write,
	): Promise<T> =>
		readConnectorBody(
			await send(path, signal, write),
			schema,
			path,
			client.target,
		);

	const customerPath = (id: string): string =>
		`${DOMAIN_LANE_BASE}/customers/${encodeURIComponent(id)}`;
	const invoicePath = (id: string): string =>
		`${DOMAIN_LANE_BASE}/invoices/${encodeURIComponent(id)}`;
	const linePath = (invoiceId: string, lineId: string): string =>
		`${invoicePath(invoiceId)}/lines/${encodeURIComponent(lineId)}`;
	const creditNotePath = (id: string): string =>
		`${DOMAIN_LANE_BASE}/credit-notes/${encodeURIComponent(id)}`;
	const fetchPdf = async (
		path: string,
		signal: AbortSignal | undefined,
	): Promise<InvoicePdf> => {
		const response = await send(path, signal);
		const filename = PDF_FILENAME.exec(
			response.headers.get("content-disposition") ?? "",
		)?.[1];
		if (
			filename === undefined ||
			response.headers.get("content-type") !== "application/pdf"
		) {
			throw new ConnectorError(
				"protocol",
				`Connector answered ${path} with something that is not a PDF.`,
				response.status,
			);
		}
		return { filename, blob: await response.blob() };
	};
	const subscriptionPath = (id: string): string =>
		`${DOMAIN_LANE_BASE}/subscriptions/${encodeURIComponent(id)}`;
	const checkoutSessionPath = (id: string): string =>
		`${DOMAIN_LANE_BASE}/checkout-sessions/${encodeURIComponent(id)}`;
	const meterPath = (id: string): string =>
		`${DOMAIN_LANE_BASE}/meters/${encodeURIComponent(id)}`;
	const testClockPath = (id: string): string =>
		`${DOMAIN_LANE_BASE}/test-clocks/${encodeURIComponent(id)}`;
	const paymentMethodPath = (id: string): string =>
		`${DOMAIN_LANE_BASE}/payment-methods/${encodeURIComponent(id)}`;
	const payoutPath = (id: string): string =>
		`${DOMAIN_LANE_BASE}/payouts/${encodeURIComponent(id)}`;
	const benefitPath = (id: string): string =>
		`${DOMAIN_LANE_BASE}/benefits/${encodeURIComponent(id)}`;

	return {
		id: client.id,
		fetchOverview: (signal) =>
			request(`${DOMAIN_LANE_BASE}/overview`, domainOverviewSchema, signal),
		getProviderReport: (signal) =>
			request(
				`${DOMAIN_LANE_BASE}/provider_report`,
				providersReportSchema,
				signal,
			),
		getX402Facilitator: (signal) =>
			request(
				`${DOMAIN_LANE_BASE}/x402-facilitator`,
				x402FacilitatorViewSchema,
				signal,
			),
		listX402Payments: (query, signal) => {
			const encoded = encodeX402PaymentListQuery(query);
			return request(
				`${DOMAIN_LANE_BASE}/x402-payments${encoded === "" ? "" : `?${encoded}`}`,
				x402PaymentListSchema,
				signal,
			);
		},
		getX402Payment: (id, signal) =>
			request(
				`${DOMAIN_LANE_BASE}/x402-payments/${encodeURIComponent(id)}`,
				x402PaymentDetailSchema,
				signal,
			),
		keepX402Payment: (id, input, signal) =>
			request(
				`${DOMAIN_LANE_BASE}/x402-payments/${encodeURIComponent(id)}/keep`,
				x402PaymentDetailSchema,
				signal,
				{ method: "POST", body: input },
			),
		getMrrReport: (query, signal) => {
			const encoded = encodeReportQuery(query);
			return request(
				`${DOMAIN_LANE_BASE}/reports/mrr${encoded === "" ? "" : `?${encoded}`}`,
				mrrReportSchema,
				signal,
			);
		},
		getRevenueReport: (query, signal) => {
			const encoded = encodeReportQuery(query);
			return request(
				`${DOMAIN_LANE_BASE}/reports/revenue${encoded === "" ? "" : `?${encoded}`}`,
				revenueReportSchema,
				signal,
			);
		},
		getInflowReconciliation: (query, signal) => {
			const encoded = encodeInflowReconciliationQuery(query);
			return request(
				`${DOMAIN_LANE_BASE}/reconciliation/inflows${encoded === "" ? "" : `?${encoded}`}`,
				inflowReconciliationSchema,
				signal,
			);
		},
		fetchCustomers: (query, signal) => {
			const encoded = encodeCustomerListQuery(query);
			return request(
				`${DOMAIN_LANE_BASE}/customers${encoded === "" ? "" : `?${encoded}`}`,
				customerListSchema,
				signal,
			);
		},
		fetchCustomer: (id, signal) =>
			request(
				`${DOMAIN_LANE_BASE}/customers/${encodeURIComponent(id)}`,
				customerDetailSchema,
				signal,
			),
		fetchCustomerState: (id, signal) =>
			request(
				`${DOMAIN_LANE_BASE}/customers/${encodeURIComponent(id)}/state`,
				customerStateSchema,
				signal,
			),
		createCustomer: (input, signal) =>
			request(`${DOMAIN_LANE_BASE}/customers`, customerSummarySchema, signal, {
				method: "POST",
				body: input,
			}),
		updateCustomer: (id, input, signal) =>
			request(
				`${DOMAIN_LANE_BASE}/customers/${encodeURIComponent(id)}`,
				customerSummarySchema,
				signal,
				{ method: "PUT", body: input },
			),
		deleteCustomer: (id, signal) =>
			request(
				`${DOMAIN_LANE_BASE}/customers/${encodeURIComponent(id)}`,
				customerDeletedSchema,
				signal,
				{ method: "DELETE" },
			),
		listCustomerBalanceTransactions: (customerId, query, signal) => {
			const encoded = encodeCustomerBalanceTransactionListQuery(query);
			return request(
				`${customerPath(customerId)}/balance-transactions${encoded === "" ? "" : `?${encoded}`}`,
				customerBalanceTransactionListSchema,
				signal,
			);
		},
		createCustomerBalanceTransaction: (customerId, input, signal) =>
			request(
				`${customerPath(customerId)}/balance-transactions`,
				customerBalanceTransactionSchema,
				signal,
				{ method: "POST", body: input },
			),
		listPaymentIntents: (query, signal) => {
			const encoded = encodePaymentIntentListQuery(query);
			return request(
				`${DOMAIN_LANE_BASE}/payment-intents${encoded === "" ? "" : `?${encoded}`}`,
				paymentIntentListSchema,
				signal,
			);
		},
		getPaymentIntent: (id, signal) =>
			request(
				`${DOMAIN_LANE_BASE}/payment-intents/${encodeURIComponent(id)}`,
				paymentIntentDetailSchema,
				signal,
			),
		listTransactions: (query, signal) => {
			const encoded = encodeTransactionListQuery(query);
			return request(
				`${DOMAIN_LANE_BASE}/transactions${encoded === "" ? "" : `?${encoded}`}`,
				transactionListSchema,
				signal,
			);
		},
		getTransaction: (id, signal) =>
			request(
				`${DOMAIN_LANE_BASE}/transactions/${encodeURIComponent(id)}`,
				transactionDetailSchema,
				signal,
			),
		listReceipts: (query, signal) => {
			const encoded = encodeReceiptListQuery(query);
			return request(
				`${DOMAIN_LANE_BASE}/receipts${encoded === "" ? "" : `?${encoded}`}`,
				receiptListSchema,
				signal,
			);
		},
		getReceipt: (id, signal) =>
			request(
				`${DOMAIN_LANE_BASE}/receipts/${encodeURIComponent(id)}`,
				receiptDetailSchema,
				signal,
			),
		getRefund: (id, signal) =>
			request(
				`${DOMAIN_LANE_BASE}/refunds/${encodeURIComponent(id)}`,
				refundDetailSchema,
				signal,
			),
		createRefund: (input, signal) =>
			request(`${DOMAIN_LANE_BASE}/refunds`, refundDetailSchema, signal, {
				method: "POST",
				body: input,
			}),
		processRefund: (id, signal) =>
			request(
				`${DOMAIN_LANE_BASE}/refunds/${encodeURIComponent(id)}/process`,
				refundDetailSchema,
				signal,
				{ method: "POST" },
			),
		cancelRefund: (id, signal) =>
			request(
				`${DOMAIN_LANE_BASE}/refunds/${encodeURIComponent(id)}/cancel`,
				refundDetailSchema,
				signal,
				{ method: "POST" },
			),
		attachRefundTransaction: (id, input, signal) =>
			request(
				`${DOMAIN_LANE_BASE}/refunds/${encodeURIComponent(id)}/attach`,
				refundDetailSchema,
				signal,
				{ method: "POST", body: input },
			),
		listProviderCallbacks: (query, signal) => {
			const encoded = encodeProviderCallbackListQuery(query);
			return request(
				`${DOMAIN_LANE_BASE}/callbacks${encoded === "" ? "" : `?${encoded}`}`,
				providerCallbackListSchema,
				signal,
			);
		},
		getProviderCallback: (id, signal) =>
			request(
				`${DOMAIN_LANE_BASE}/callbacks/${encodeURIComponent(id)}`,
				providerCallbackDetailSchema,
				signal,
			),
		searchCorrelation: (term, signal) =>
			request(
				`${DOMAIN_LANE_BASE}/search?${new URLSearchParams({ q: term })}`,
				correlationSearchSchema,
				signal,
			),
		creditReceipt: (id, input, signal) =>
			request(
				`${DOMAIN_LANE_BASE}/receipts/${encodeURIComponent(id)}/credit`,
				receiptDetailSchema,
				signal,
				{ method: "POST", body: input },
			),
		resolveReceipt: (id, input, signal) =>
			request(
				`${DOMAIN_LANE_BASE}/receipts/${encodeURIComponent(id)}/resolve`,
				receiptDetailSchema,
				signal,
				{ method: "POST", body: input },
			),
		reassignReceiptCredit: (id, input, signal) =>
			request(
				`${DOMAIN_LANE_BASE}/receipts/${encodeURIComponent(id)}/reassign_credit`,
				receiptDetailSchema,
				signal,
				{ method: "POST", body: input },
			),
		listPaymentMethods: (query, signal) => {
			const encoded = encodePaymentMethodListQuery(query);
			return request(
				`${DOMAIN_LANE_BASE}/payment-methods${encoded === "" ? "" : `?${encoded}`}`,
				paymentMethodListSchema,
				signal,
			);
		},
		getPaymentMethod: (id, signal) =>
			request(paymentMethodPath(id), paymentMethodDetailSchema, signal),
		createPaymentMethod: (input, signal) =>
			request(
				`${DOMAIN_LANE_BASE}/payment-methods`,
				paymentMethodDetailSchema,
				signal,
				{ method: "POST", body: input },
			),
		updatePaymentMethod: (id, patch, signal) =>
			request(paymentMethodPath(id), paymentMethodDetailSchema, signal, {
				method: "PUT",
				body: patch,
			}),
		attachPaymentMethod: (id, input, signal) =>
			request(
				`${paymentMethodPath(id)}/attach`,
				paymentMethodDetailSchema,
				signal,
				{ method: "POST", body: input },
			),
		detachPaymentMethod: (id, signal) =>
			request(
				`${paymentMethodPath(id)}/detach`,
				paymentMethodDetailSchema,
				signal,
				{ method: "POST" },
			),
		makeDefaultPaymentMethod: (id, signal) =>
			request(
				`${paymentMethodPath(id)}/default`,
				paymentMethodDetailSchema,
				signal,
				{ method: "POST" },
			),
		deletePaymentMethod: (id, signal) =>
			request(paymentMethodPath(id), paymentMethodDeletedSchema, signal, {
				method: "DELETE",
			}),
		listBenefits: (query, signal) => {
			const encoded = encodeBenefitListQuery(query);
			return request(
				`${DOMAIN_LANE_BASE}/benefits${encoded === "" ? "" : `?${encoded}`}`,
				benefitListSchema,
				signal,
			);
		},
		getBenefit: (id, signal) =>
			request(benefitPath(id), benefitDetailSchema, signal),
		listGithubRepositories: (signal) =>
			request(
				`${DOMAIN_LANE_BASE}/benefits/github-repositories`,
				githubRepositoryListSchema,
				signal,
			),
		createBenefit: (input, signal) =>
			request(`${DOMAIN_LANE_BASE}/benefits`, benefitDetailSchema, signal, {
				method: "POST",
				body: input,
			}),
		updateBenefit: (id, patch, signal) =>
			request(benefitPath(id), benefitDetailSchema, signal, {
				method: "PUT",
				body: patch,
			}),
		deleteBenefit: (id, signal) =>
			request(benefitPath(id), benefitDeletedSchema, signal, {
				method: "DELETE",
			}),
		attachBenefitProduct: (id, input, signal) =>
			request(`${benefitPath(id)}/products`, benefitDetailSchema, signal, {
				method: "POST",
				body: input,
			}),
		detachBenefitProduct: (id, productId, signal) =>
			request(
				`${benefitPath(id)}/products/${encodeURIComponent(productId)}`,
				benefitDetailSchema,
				signal,
				{ method: "DELETE" },
			),
		listBenefitGrants: (query, signal) => {
			const encoded = encodeBenefitGrantListQuery(query);
			return request(
				`${DOMAIN_LANE_BASE}/benefit-grants${encoded === "" ? "" : `?${encoded}`}`,
				benefitGrantListSchema,
				signal,
			);
		},
		getBenefitGrant: (id, signal) =>
			request(
				`${DOMAIN_LANE_BASE}/benefit-grants/${encodeURIComponent(id)}`,
				benefitGrantDetailSchema,
				signal,
			),
		listEvents: (query, signal) => {
			const encoded = encodeEventListQuery(query);
			return request(
				`${DOMAIN_LANE_BASE}/events${encoded === "" ? "" : `?${encoded}`}`,
				eventListSchema,
				signal,
			);
		},
		getEvent: (id, signal) =>
			request(
				`${DOMAIN_LANE_BASE}/events/${encodeURIComponent(id)}`,
				eventDetailSchema,
				signal,
			),
		listWebhookEndpoints: (query, signal) => {
			const encoded = encodeWebhookEndpointListQuery(query);
			return request(
				`${DOMAIN_LANE_BASE}/webhooks${encoded === "" ? "" : `?${encoded}`}`,
				webhookEndpointListSchema,
				signal,
			);
		},
		getWebhookEndpoint: (id, signal) =>
			request(
				`${DOMAIN_LANE_BASE}/webhooks/${encodeURIComponent(id)}`,
				webhookEndpointDetailSchema,
				signal,
			),
		enableWebhookEndpoint: (id, signal) =>
			request(
				`${DOMAIN_LANE_BASE}/webhooks/${encodeURIComponent(id)}/enable`,
				webhookEndpointFullSchema,
				signal,
				{ method: "POST", body: {} },
			),
		rotateWebhookEndpointSecret: (id, input, signal) =>
			request(
				`${DOMAIN_LANE_BASE}/webhooks/${encodeURIComponent(id)}/rotate_secret`,
				webhookEndpointSecretRotationSchema,
				signal,
				{ method: "POST", body: input },
			),
		revealWebhookEndpointSecret: (id, signal) =>
			request(
				`${DOMAIN_LANE_BASE}/webhooks/${encodeURIComponent(id)}/secret`,
				webhookEndpointSecretSchema,
				signal,
			),
		listWebhookDeliveries: (query, signal) => {
			const encoded = encodeDeliveryListQuery(query);
			return request(
				`${DOMAIN_LANE_BASE}/webhook-deliveries${encoded === "" ? "" : `?${encoded}`}`,
				deliveryListSchema,
				signal,
			);
		},
		getWebhookDelivery: (id, signal) =>
			request(
				`${DOMAIN_LANE_BASE}/webhook-deliveries/${encodeURIComponent(id)}`,
				webhookDeliveryDetailSchema,
				signal,
			),
		sendWebhookEndpointTest: (id, signal) =>
			request(
				`${DOMAIN_LANE_BASE}/webhooks/${encodeURIComponent(id)}/test`,
				deliverySummarySchema,
				signal,
				{ method: "POST" },
			),
		retryWebhookDelivery: (id, signal) =>
			request(
				`${DOMAIN_LANE_BASE}/webhook-deliveries/${encodeURIComponent(id)}/retry`,
				deliverySummarySchema,
				signal,
				{ method: "POST" },
			),
		listProducts: (query, signal) => {
			const encoded = encodeProductListQuery(query);
			return request(
				`${DOMAIN_LANE_BASE}/products${encoded === "" ? "" : `?${encoded}`}`,
				productListSchema,
				signal,
			);
		},
		getProduct: (id, signal) =>
			request(
				`${DOMAIN_LANE_BASE}/products/${encodeURIComponent(id)}`,
				productDetailSchema,
				signal,
			),
		createProduct: (input, signal) =>
			request(`${DOMAIN_LANE_BASE}/products`, productSummarySchema, signal, {
				method: "POST",
				body: input,
			}),
		updateProduct: (id, patch, signal) =>
			request(
				`${DOMAIN_LANE_BASE}/products/${encodeURIComponent(id)}`,
				productSummarySchema,
				signal,
				{ method: "PUT", body: patch },
			),
		archiveProduct: (id, signal) =>
			request(
				`${DOMAIN_LANE_BASE}/products/${encodeURIComponent(id)}/archive`,
				productSummarySchema,
				signal,
				{ method: "POST" },
			),
		unarchiveProduct: (id, signal) =>
			request(
				`${DOMAIN_LANE_BASE}/products/${encodeURIComponent(id)}/unarchive`,
				productSummarySchema,
				signal,
				{ method: "POST" },
			),
		deleteProduct: (id, signal) =>
			request(
				`${DOMAIN_LANE_BASE}/products/${encodeURIComponent(id)}`,
				productDeletedSchema,
				signal,
				{ method: "DELETE" },
			),
		listPrices: (query, signal) => {
			const encoded = encodePriceListQuery(query);
			return request(
				`${DOMAIN_LANE_BASE}/prices${encoded === "" ? "" : `?${encoded}`}`,
				priceListSchema,
				signal,
			);
		},
		getPrice: (id, signal) =>
			request(
				`${DOMAIN_LANE_BASE}/prices/${encodeURIComponent(id)}`,
				priceDetailSchema,
				signal,
			),
		createPrice: (input, signal) =>
			request(`${DOMAIN_LANE_BASE}/prices`, priceCreateResultSchema, signal, {
				method: "POST",
				body: input,
			}),
		updatePrice: (id, patch, signal) =>
			request(
				`${DOMAIN_LANE_BASE}/prices/${encodeURIComponent(id)}`,
				priceSummarySchema,
				signal,
				{ method: "PUT", body: patch },
			),
		archivePrice: (id, signal) =>
			request(
				`${DOMAIN_LANE_BASE}/prices/${encodeURIComponent(id)}/archive`,
				priceArchivedSchema,
				signal,
				{ method: "POST" },
			),
		listMeters: (query, signal) => {
			const encoded = encodeMeterListQuery(query);
			return request(
				`${DOMAIN_LANE_BASE}/meters${encoded === "" ? "" : `?${encoded}`}`,
				meterListSchema,
				signal,
			);
		},
		listDiscounts: (query, signal) => {
			const encoded = encodeDiscountListQuery(query);
			return request(
				`${DOMAIN_LANE_BASE}/discounts${encoded === "" ? "" : `?${encoded}`}`,
				discountListSchema,
				signal,
			);
		},
		getDiscount: (id, signal) =>
			request(
				`${DOMAIN_LANE_BASE}/discounts/${encodeURIComponent(id)}`,
				discountDetailSchema,
				signal,
			),
		createDiscount: (input, signal) =>
			request(`${DOMAIN_LANE_BASE}/discounts`, discountSummarySchema, signal, {
				method: "POST",
				body: input,
			}),
		updateDiscount: (id, patch, signal) =>
			request(
				`${DOMAIN_LANE_BASE}/discounts/${encodeURIComponent(id)}`,
				discountSummarySchema,
				signal,
				{ method: "PUT", body: patch },
			),
		deleteDiscount: (id, signal) =>
			request(
				`${DOMAIN_LANE_BASE}/discounts/${encodeURIComponent(id)}`,
				discountDeletedSchema,
				signal,
				{ method: "DELETE" },
			),
		listInvoices: (query, signal) => {
			const encoded = encodeInvoiceListQuery(query);
			return request(
				`${DOMAIN_LANE_BASE}/invoices${encoded === "" ? "" : `?${encoded}`}`,
				invoiceListSchema,
				signal,
			);
		},
		getInvoice: (id, signal) =>
			request(invoicePath(id), invoiceDetailSchema, signal),
		getInvoicePdf: (id, signal) => fetchPdf(`${invoicePath(id)}/pdf`, signal),
		getCreditNotePdf: (id, signal) =>
			fetchPdf(`${creditNotePath(id)}/pdf`, signal),
		createInvoice: (input, signal) =>
			request(`${DOMAIN_LANE_BASE}/invoices`, invoiceSummarySchema, signal, {
				method: "POST",
				body: input,
			}),
		updateInvoice: (id, patch, signal) =>
			request(invoicePath(id), invoiceSummarySchema, signal, {
				method: "PUT",
				body: patch,
			}),
		finalizeInvoice: (id, signal) =>
			request(`${invoicePath(id)}/finalize`, invoiceSummarySchema, signal, {
				method: "POST",
			}),
		voidInvoice: (id, signal) =>
			request(`${invoicePath(id)}/void`, invoiceSummarySchema, signal, {
				method: "POST",
			}),
		markInvoiceUncollectible: (id, signal) =>
			request(
				`${invoicePath(id)}/mark_uncollectible`,
				invoiceSummarySchema,
				signal,
				{ method: "POST" },
			),
		createInvoiceLine: (invoiceId, input, signal) =>
			request(`${invoicePath(invoiceId)}/lines`, invoiceLineSchema, signal, {
				method: "POST",
				body: input,
			}),
		updateInvoiceLine: (invoiceId, lineId, patch, signal) =>
			request(linePath(invoiceId, lineId), invoiceLineSchema, signal, {
				method: "PUT",
				body: patch,
			}),
		deleteInvoiceLine: (invoiceId, lineId, signal) =>
			request(linePath(invoiceId, lineId), invoiceLineDeletedSchema, signal, {
				method: "DELETE",
			}),
		listCreditNotes: (query, signal) => {
			const encoded = encodeCreditNoteListQuery(query);
			return request(
				`${DOMAIN_LANE_BASE}/credit-notes${encoded === "" ? "" : `?${encoded}`}`,
				creditNoteListSchema,
				signal,
			);
		},
		getCreditNote: (id, signal) =>
			request(creditNotePath(id), creditNoteDetailSchema, signal),
		createCreditNote: (input, signal) =>
			request(
				`${DOMAIN_LANE_BASE}/credit-notes`,
				creditNoteDetailSchema,
				signal,
				{ method: "POST", body: input },
			),
		voidCreditNote: (id, signal) =>
			request(`${creditNotePath(id)}/void`, creditNoteDetailSchema, signal, {
				method: "POST",
			}),
		listPayouts: (query, signal) => {
			const encoded = encodePayoutListQuery(query);
			return request(
				`${DOMAIN_LANE_BASE}/payouts${encoded === "" ? "" : `?${encoded}`}`,
				payoutListSchema,
				signal,
			);
		},
		getPayout: (id, signal) =>
			request(payoutPath(id), payoutDetailSchema, signal),
		createPayout: (input, signal) =>
			request(`${DOMAIN_LANE_BASE}/payouts`, payoutDetailSchema, signal, {
				method: "POST",
				body: input,
			}),
		processPayout: (id, signal) =>
			request(`${payoutPath(id)}/process`, payoutDetailSchema, signal, {
				method: "POST",
			}),
		cancelPayout: (id, signal) =>
			request(`${payoutPath(id)}/cancel`, payoutDetailSchema, signal, {
				method: "POST",
			}),
		getAccountBalance: (signal) =>
			request(
				`${DOMAIN_LANE_BASE}/payouts/balance`,
				accountBalanceSnapshotSchema,
				signal,
			),
		requestAccountBalance: (signal) =>
			request(
				`${DOMAIN_LANE_BASE}/payouts/balance`,
				accountBalanceRequestedSchema,
				signal,
				{ method: "POST" },
			),
		listSubscriptions: (query, signal) => {
			const encoded = encodeSubscriptionListQuery(query);
			return request(
				`${DOMAIN_LANE_BASE}/subscriptions${encoded === "" ? "" : `?${encoded}`}`,
				subscriptionListSchema,
				signal,
			);
		},
		getSubscription: (id, signal) =>
			request(subscriptionPath(id), subscriptionDetailSchema, signal),
		cancelSubscription: (id, input, signal) =>
			request(
				`${subscriptionPath(id)}/cancel`,
				subscriptionCancelResultSchema,
				signal,
				{ method: "POST", body: input },
			),
		keepSubscription: (id, signal) =>
			request(
				`${subscriptionPath(id)}/keep`,
				subscriptionSummarySchema,
				signal,
				{
					method: "POST",
					body: {},
				},
			),
		setSubscriptionBillingThreshold: (id, input, signal) =>
			request(
				`${subscriptionPath(id)}/billing-threshold`,
				subscriptionSummarySchema,
				signal,
				{ method: "POST", body: input },
			),
		pauseSubscription: (id, input, signal) =>
			request(
				`${subscriptionPath(id)}/pause`,
				subscriptionSummarySchema,
				signal,
				{ method: "POST", body: input },
			),
		cancelSubscriptionChange: (id, input, signal) =>
			request(
				`${subscriptionPath(id)}/cancel_change`,
				subscriptionSummarySchema,
				signal,
				{ method: "POST", body: input },
			),
		resumeSubscription: (id, input, signal) =>
			request(
				`${subscriptionPath(id)}/resume`,
				subscriptionSummarySchema,
				signal,
				{ method: "POST", body: input },
			),
		listCheckoutSessions: (query, signal) => {
			const encoded = encodeCheckoutSessionListQuery(query);
			return request(
				`${DOMAIN_LANE_BASE}/checkout-sessions${encoded === "" ? "" : `?${encoded}`}`,
				checkoutSessionListSchema,
				signal,
			);
		},
		getCheckoutSession: (id, signal) =>
			request(checkoutSessionPath(id), checkoutSessionDetailSchema, signal),
		createCheckoutSession: (input, signal) =>
			request(
				`${DOMAIN_LANE_BASE}/checkout-sessions`,
				checkoutSessionSummarySchema,
				signal,
				{ method: "POST", body: input },
			),
		listPaymentLinks: (query, signal) => {
			const encoded = encodePaymentLinkListQuery(query);
			return request(
				`${DOMAIN_LANE_BASE}/payment-links${encoded === "" ? "" : `?${encoded}`}`,
				paymentLinkListSchema,
				signal,
			);
		},
		expireCheckoutSession: (id, signal) =>
			request(
				`${checkoutSessionPath(id)}/expire`,
				checkoutSessionSummarySchema,
				signal,
				{ method: "POST", body: {} },
			),
		getMeter: (id, signal) => request(meterPath(id), meterDetailSchema, signal),
		createMeter: (input, signal) =>
			request(`${DOMAIN_LANE_BASE}/meters`, meterSummarySchema, signal, {
				method: "POST",
				body: input,
			}),
		updateMeter: (id, input, signal) =>
			request(meterPath(id), meterSummarySchema, signal, {
				method: "POST",
				body: input,
			}),
		getMeterUsage: (id, query, signal) =>
			request(
				`${meterPath(id)}/usage?${encodeMeterUsageQuery(query)}`,
				meterUsageSchema,
				signal,
			),
		listUsageEvents: (query, signal) => {
			const encoded = encodeUsageEventListQuery(query);
			return request(
				`${DOMAIN_LANE_BASE}/usage-events${encoded === "" ? "" : `?${encoded}`}`,
				usageEventListSchema,
				signal,
			);
		},
		createUsageEvent: (input, signal) =>
			request(
				`${DOMAIN_LANE_BASE}/usage-events`,
				usageEventSummarySchema,
				signal,
				{ method: "POST", body: input },
			),
		listTestClocks: (query, signal) => {
			const encoded = encodeTestClockListQuery(query);
			return request(
				`${DOMAIN_LANE_BASE}/test-clocks${encoded === "" ? "" : `?${encoded}`}`,
				testClockListSchema,
				signal,
			);
		},
		getTestClock: (id, signal) =>
			request(testClockPath(id), testClockDetailSchema, signal),
		createTestClock: (input, signal) =>
			request(
				`${DOMAIN_LANE_BASE}/test-clocks`,
				testClockSummarySchema,
				signal,
				{
					method: "POST",
					body: input,
				},
			),
		advanceTestClock: (id, input, signal) =>
			request(`${testClockPath(id)}/advance`, testClockSummarySchema, signal, {
				method: "POST",
				body: input,
			}),
		deleteTestClock: (id, signal) =>
			request(testClockPath(id), testClockDeletedSchema, signal, {
				method: "DELETE",
			}),
		fetchRelated: (key, parentId, query, signal) =>
			request(
				`${relatedPath(key, parentId)}?${encodeRelatedWireQuery(query)}`,
				// SAFETY: relatedPageSchemaFor(key) parses exactly the row schema registered for key.
				relatedPageSchemaFor(key) as unknown as z.ZodType<
					RelatedPage<typeof key>
				>,
				signal,
			),
	};
};
