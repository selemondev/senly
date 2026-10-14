import type * as z from "zod";

import {
	benefitDeletedSchema,
	benefitDetailSchema,
	benefitGrantDetailSchema,
	benefitGrantListSchema,
	benefitListSchema,
	checkoutSessionDetailSchema,
	checkoutSessionListSchema,
	checkoutSessionSummarySchema,
	customerDeletedSchema,
	customerDetailSchema,
	customerListSchema,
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
	encodeCustomerListQuery,
	encodeDeliveryListQuery,
	encodeDiscountListQuery,
	encodeEventListQuery,
	encodeInvoiceListQuery,
	encodeMeterListQuery,
	encodeTestClockListQuery,
	encodeMeterUsageQuery,
	encodePaymentIntentListQuery,
	encodePaymentMethodListQuery,
	encodePriceListQuery,
	encodeProductListQuery,
	encodeReceiptListQuery,
	encodeSubscriptionListQuery,
	encodeTransactionListQuery,
	encodeUsageEventListQuery,
	encodeWebhookEndpointListQuery,
	eventDetailSchema,
	eventListSchema,
	invoiceDetailSchema,
	invoiceLineDeletedSchema,
	invoiceLineSchema,
	invoiceListSchema,
	invoiceSummarySchema,
	meterDetailSchema,
	meterListSchema,
	meterSummarySchema,
	meterUsageSchema,
	paymentIntentDetailSchema,
	paymentIntentListSchema,
	paymentMethodDeletedSchema,
	paymentMethodDetailSchema,
	paymentMethodListSchema,
	priceArchivedSchema,
	priceCreateResultSchema,
	priceDetailSchema,
	priceListSchema,
	priceSummarySchema,
	productDeletedSchema,
	productDetailSchema,
	productListSchema,
	productSummarySchema,
	receiptDetailSchema,
	receiptListSchema,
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
	webhookEndpointListSchema,
} from "../../../src/lanes/domain/contract";
import type {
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
	CheckoutSessionDetail,
	CheckoutSessionList,
	CheckoutSessionListQueryInput,
	CheckoutSessionSummary,
	CustomerCreateInput,
	CustomerDeleted,
	CustomerDetail,
	CustomerList,
	CustomerListQueryInput,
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
	ReceiptDetail,
	ReceiptList,
	ReceiptListQueryInput,
	SubscriptionCancelInput,
	SubscriptionCancelResult,
	SubscriptionDetail,
	SubscriptionList,
	SubscriptionListQueryInput,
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
	WebhookEndpointList,
	WebhookEndpointListQueryInput,
} from "../../../src/lanes/domain/contract";
import { ConnectorError } from "./connector";
import type { ConnectorClient } from "./connector";
import type { Pairing } from "./pairing";

/** The lane's `{ code, message }` error body; pages branch on its code, since an unknown customer needs a different screen from an unreadable instance. */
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

export type DomainClient = {
	/** Same pairing identity the handshake key uses, so caches drop together. */
	id: string;
	fetchOverview(signal?: AbortSignal): Promise<DomainOverview>;
	fetchCustomers(
		query: CustomerListQueryInput,
		signal?: AbortSignal,
	): Promise<CustomerList>;
	fetchCustomer(id: string, signal?: AbortSignal): Promise<CustomerDetail>;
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
	/** Metadata only: the phone number and provider are fixed. */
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
	/** The default lives on the customer the method is attached to. */
	makeDefaultPaymentMethod(
		id: string,
		signal?: AbortSignal,
	): Promise<PaymentMethodDetail>;
	/** The SDK refuses a method that is still attached. */
	deletePaymentMethod(
		id: string,
		signal?: AbortSignal,
	): Promise<PaymentMethodDeleted>;
	listBenefits(
		query: BenefitListQueryInput,
		signal?: AbortSignal,
	): Promise<BenefitList>;
	/** Deleted benefits open too. */
	getBenefit(id: string, signal?: AbortSignal): Promise<BenefitDetail>;
	createBenefit(
		input: BenefitCreateInput,
		signal?: AbortSignal,
	): Promise<BenefitDetail>;
	/** The type and slug are fixed. */
	updateBenefit(
		id: string,
		patch: BenefitUpdateInput,
		signal?: AbortSignal,
	): Promise<BenefitDetail>;
	/** The SDK refuses a benefit that customers still hold. */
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
	listWebhookDeliveries(
		query: DeliveryListQueryInput,
		signal?: AbortSignal,
	): Promise<DeliveryList>;
	getWebhookDelivery(
		id: string,
		signal?: AbortSignal,
	): Promise<WebhookDeliveryDetail>;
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
	/** Also deactivates every price on the product: the SDK cascades it. */
	archiveProduct(id: string, signal?: AbortSignal): Promise<ProductSummary>;
	/** Reactivates the product alone; its prices stay as they are. */
	unarchiveProduct(id: string, signal?: AbortSignal): Promise<ProductSummary>;
	deleteProduct(id: string, signal?: AbortSignal): Promise<ProductDeleted>;
	listPrices(
		query: PriceListQueryInput,
		signal?: AbortSignal,
	): Promise<PriceList>;
	getPrice(id: string, signal?: AbortSignal): Promise<PriceDetail>;
	/** Answers `partial` when the price exists but a later create step failed; both are a 201, never a rejection. */
	createPrice(
		input: PriceCreateInputDraft,
		signal?: AbortSignal,
	): Promise<PriceCreateResult>;
	updatePrice(
		id: string,
		patch: PriceUpdateInput,
		signal?: AbortSignal,
	): Promise<PriceSummary>;
	/** Final: an archived price can never be reactivated. */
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
	/** Only name, description, active and metadata: the rest is fixed. */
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
	/** Always a draft with no lines: lines are added one at a time. */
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
	/** Final: a voided invoice can't be reopened. */
	voidInvoice(id: string, signal?: AbortSignal): Promise<InvoiceSummary>;
	/** Final, and only from Open. */
	markInvoiceUncollectible(
		id: string,
		signal?: AbortSignal,
	): Promise<InvoiceSummary>;
	/** The SDK recalculates the invoice's totals in the same write. */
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
	pauseSubscription(
		id: string,
		input: SubscriptionPauseInput,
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
	/** Always a payment-mode session; `idempotencyKey` makes a resubmit a replay. */
	createCheckoutSession(
		input: CheckoutSessionCreateInput,
		signal?: AbortSignal,
	): Promise<CheckoutSessionSummary>;
	expireCheckoutSession(
		id: string,
		signal?: AbortSignal,
	): Promise<CheckoutSessionSummary>;
	getMeter(id: string, signal?: AbortSignal): Promise<MeterDetail>;
	createMeter(
		input: MeterCreateInput,
		signal?: AbortSignal,
	): Promise<MeterSummary>;
	/** Name and active only: a meter's billing terms are fixed once created. */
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
	/** `idempotencyKey` makes a resubmit a replay. */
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
	/** Answers the clock as `ADVANCING`; the worker moves it on. */
	advanceTestClock(
		id: string,
		input: TestClockAdvanceInput,
		signal?: AbortSignal,
	): Promise<TestClockSummary>;
	deleteTestClock(id: string, signal?: AbortSignal): Promise<TestClockDeleted>;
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
		} catch {
			// A non-JSON error body is a protocol failure, handled below.
		}
		const parsed = domainErrorSchema.safeParse(body);
		if (parsed.success) {
			throw new DomainLaneError(
				parsed.data.code,
				parsed.data.message,
				response.status,
			);
		}
		// A read-only lane also refuses a write with 403, so the envelope decides, not the status.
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

	const request = async <T>(
		path: string,
		schema: z.ZodType<T>,
		signal: AbortSignal | undefined,
		write?: Write,
	): Promise<T> => {
		const headers: Record<string, string> = {
			"x-studio-token": pairing.token,
		};
		// A DELETE with a content-type but no body leaves the connector guessing.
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

		// The dev proxy answers 599 when the connector refused the connection.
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

		const parsed = schema.safeParse(await response.json());
		if (!parsed.success) {
			throw new ConnectorError(
				"protocol",
				`The connector's ${path} response did not match what Studio expects.`,
			);
		}
		return parsed.data;
	};

	const invoicePath = (id: string): string =>
		`${DOMAIN_LANE_BASE}/invoices/${encodeURIComponent(id)}`;
	const linePath = (invoiceId: string, lineId: string): string =>
		`${invoicePath(invoiceId)}/lines/${encodeURIComponent(lineId)}`;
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
	const benefitPath = (id: string): string =>
		`${DOMAIN_LANE_BASE}/benefits/${encodeURIComponent(id)}`;

	return {
		id: client.id,
		fetchOverview: (signal) =>
			request(`${DOMAIN_LANE_BASE}/overview`, domainOverviewSchema, signal),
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
		// Action paths rather than a PUT of `active`, so the lane journals the op the user meant.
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
		// An action path rather than a DELETE, so the lane journals the op the user meant and the price keeps its page.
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
		// Action paths, like the product archive, so the lane journals the op the user meant.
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
		pauseSubscription: (id, input, signal) =>
			request(
				`${subscriptionPath(id)}/pause`,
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
	};
};
