import {
	keepPreviousData,
	skipToken,
	useMutation,
	useQuery,
	useQueryClient,
} from "@tanstack/react-query";
import type { UseMutationResult, UseQueryResult } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import type {
	CancelResult,
	QueryRequest,
	QueryResult,
	RowCount,
	RowsPage,
	RowsQuery,
	SchemaSnapshot,
} from "../../../src/lanes/database/contract";
import type {
	BenefitCreateInput,
	BenefitDeleted,
	BenefitDetail,
	BenefitGrantDetail,
	BenefitGrantList,
	BenefitGrantListQueryInput,
	BenefitList,
	BenefitListQueryInput,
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
import type {
	EventStreamQueryInput,
	LogStreamQueryInput,
	RuntimeEventFrame,
} from "../../../src/lanes/system/contract";
import {
	encodeEventStreamQuery,
	encodeLogStreamQuery,
	EVENTS_STREAM_PATH,
	LOGS_STREAM_PATH,
	runtimeEventFrameSchema,
} from "../../../src/lanes/system/contract";
import { useSession } from "../shell/session";
import type { ConnectorClient, Handshake } from "./connector";
import { ConnectorError } from "./connector";
import { DatabaseLaneError } from "./database-client";
import type { DatabaseClient } from "./database-client";
import { DomainLaneError } from "./domain-client";
import type { DomainClient } from "./domain-client";
import {
	isStaleBenefitWrite,
	isStaleCheckoutSessionWrite,
	isStaleInvoiceWrite,
	isStalePaymentMethodWrite,
	isStaleSubscriptionWrite,
} from "./domain-errors";
import { JobsLaneError } from "./jobs-client";
import type { SseFrame, StreamOutcome } from "./system-client";
import { appendCapped, nextBackoffMs, openSystemStream } from "./system-client";

/** Roots sit beside leaf keys so a mutation can drop every variant of a resource at once. */
export const studioQueryKeys = {
	// Keyed by pairing so a new connector run never reads the previous run's cached error or identity.
	handshake: (clientId: string): string[] => ["handshake", clientId],
	database: {
		all: (clientId: string): unknown[] => ["database", clientId],
		schema: (clientId: string): unknown[] => ["database", clientId, "schema"],
		rows: (clientId: string, query: RowsQuery): unknown[] => [
			"database",
			clientId,
			"rows",
			query,
		],
		// Keyed by filters too, since a filtered count and the table total are different numbers.
		count: (clientId: string, query: RowsQuery): unknown[] => [
			"database",
			clientId,
			"count",
			{ schema: query.schema, table: query.table, filters: query.filters },
		],
		query: (clientId: string): unknown[] => ["database", clientId, "query"],
	},
	domain: {
		all: (clientId: string): unknown[] => ["domain", clientId],
		overview: (clientId: string): unknown[] => ["domain", clientId, "overview"],
		// Lists key on their whole query, cursor included, so stepping back hits the entry it left.
		customers: (clientId: string, query: CustomerListQueryInput): unknown[] => [
			"domain",
			clientId,
			"customers",
			query,
		],
		customer: (clientId: string, id: string): unknown[] => [
			"domain",
			clientId,
			"customer",
			id,
		],
		paymentIntents: (
			clientId: string,
			query: PaymentIntentListQueryInput,
		): unknown[] => ["domain", clientId, "paymentIntents", query],
		paymentIntent: (clientId: string, id: string): unknown[] => [
			"domain",
			clientId,
			"paymentIntent",
			id,
		],
		transactions: (
			clientId: string,
			query: TransactionListQueryInput,
		): unknown[] => ["domain", clientId, "transactions", query],
		transaction: (clientId: string, id: string): unknown[] => [
			"domain",
			clientId,
			"transaction",
			id,
		],
		receipts: (clientId: string, query: ReceiptListQueryInput): unknown[] => [
			"domain",
			clientId,
			"receipts",
			query,
		],
		receipt: (clientId: string, id: string): unknown[] => [
			"domain",
			clientId,
			"receipt",
			id,
		],
		paymentMethods: (
			clientId: string,
			query: PaymentMethodListQueryInput,
		): unknown[] => ["domain", clientId, "payment-methods", query],
		paymentMethod: (clientId: string, id: string): unknown[] => [
			"domain",
			clientId,
			"payment-method",
			id,
		],
		benefits: (clientId: string, query: BenefitListQueryInput): unknown[] => [
			"domain",
			clientId,
			"benefits",
			query,
		],
		benefit: (clientId: string, id: string): unknown[] => [
			"domain",
			clientId,
			"benefit",
			id,
		],
		benefitGrants: (
			clientId: string,
			query: BenefitGrantListQueryInput,
		): unknown[] => ["domain", clientId, "benefit-grants", query],
		benefitGrant: (clientId: string, id: string): unknown[] => [
			"domain",
			clientId,
			"benefit-grant",
			id,
		],
		events: (clientId: string, query: EventListQueryInput): unknown[] => [
			"domain",
			clientId,
			"events",
			query,
		],
		event: (clientId: string, id: string): unknown[] => [
			"domain",
			clientId,
			"event",
			id,
		],
		webhookEndpoints: (
			clientId: string,
			query: WebhookEndpointListQueryInput,
		): unknown[] => ["domain", clientId, "webhookEndpoints", query],
		webhookEndpoint: (clientId: string, id: string): unknown[] => [
			"domain",
			clientId,
			"webhookEndpoint",
			id,
		],
		deliveries: (
			clientId: string,
			query: DeliveryListQueryInput,
		): unknown[] => ["domain", clientId, "deliveries", query],
		delivery: (clientId: string, id: string): unknown[] => [
			"domain",
			clientId,
			"delivery",
			id,
		],
		products: (clientId: string, query: ProductListQueryInput): unknown[] => [
			"domain",
			clientId,
			"products",
			query,
		],
		product: (clientId: string, id: string): unknown[] => [
			"domain",
			clientId,
			"product",
			id,
		],
		prices: (clientId: string, query: PriceListQueryInput): unknown[] => [
			"domain",
			clientId,
			"prices",
			query,
		],
		price: (clientId: string, id: string): unknown[] => [
			"domain",
			clientId,
			"price",
			id,
		],
		meters: (clientId: string, query: MeterListQueryInput): unknown[] => [
			"domain",
			clientId,
			"meters",
			query,
		],
		discounts: (clientId: string, query: DiscountListQueryInput): unknown[] => [
			"domain",
			clientId,
			"discounts",
			query,
		],
		discount: (clientId: string, id: string): unknown[] => [
			"domain",
			clientId,
			"discount",
			id,
		],
		invoices: (clientId: string, query: InvoiceListQueryInput): unknown[] => [
			"domain",
			clientId,
			"invoices",
			query,
		],
		invoice: (clientId: string, id: string): unknown[] => [
			"domain",
			clientId,
			"invoice",
			id,
		],
		subscriptions: (
			clientId: string,
			query: SubscriptionListQueryInput,
		): unknown[] => ["domain", clientId, "subscriptions", query],
		subscription: (clientId: string, id: string): unknown[] => [
			"domain",
			clientId,
			"subscription",
			id,
		],
		checkoutSessions: (
			clientId: string,
			query: CheckoutSessionListQueryInput,
		): unknown[] => ["domain", clientId, "checkout-sessions", query],
		checkoutSession: (clientId: string, id: string): unknown[] => [
			"domain",
			clientId,
			"checkout-session",
			id,
		],
		meter: (clientId: string, id: string): unknown[] => [
			"domain",
			clientId,
			"meter",
			id,
		],
		meterUsage: (
			clientId: string,
			id: string,
			query: MeterUsageQuery | null,
		): unknown[] => ["domain", clientId, "meter-usage", id, query],
		usageEvents: (
			clientId: string,
			query: UsageEventListQueryInput,
		): unknown[] => ["domain", clientId, "usage-events", query],
		testClocks: (
			clientId: string,
			query: TestClockListQueryInput,
		): unknown[] => ["domain", clientId, "test-clocks", query],
		testClock: (clientId: string, id: string): unknown[] => [
			"domain",
			clientId,
			"test-clock",
			id,
		],
	},
};

/** Connector and lane errors need the user to act, so retrying them only delays the explanation. */
export const retryTransportOnly = (
	failureCount: number,
	error: Error,
): boolean =>
	error instanceof ConnectorError ||
	error instanceof DatabaseLaneError ||
	error instanceof DomainLaneError ||
	error instanceof JobsLaneError
		? false
		: failureCount < 1;

export const useHandshake = (
	client: ConnectorClient,
): UseQueryResult<Handshake, Error> =>
	useQuery({
		queryKey: studioQueryKeys.handshake(client.id),
		queryFn: ({ signal }) => client.handshake(signal),
		// The handshake is fixed per run; the 15s poll only checks that the connector is alive.
		staleTime: Number.POSITIVE_INFINITY,
		refetchInterval: 15_000,
		// A stale token or dead connector is a UI state, not worth retrying.
		retry: (failureCount, error) =>
			error instanceof ConnectorError ? false : failureCount < 1,
	});

/** Cached for a minute since the schema rarely changes mid-run; the explorer's refresh action reloads it. */
export const useSchemaSnapshot = (
	client: DatabaseClient,
): UseQueryResult<SchemaSnapshot, Error> =>
	useQuery({
		queryKey: studioQueryKeys.database.schema(client.id),
		queryFn: ({ signal }) => client.fetchSchemaSnapshot(signal),
		staleTime: 60_000,
		refetchOnWindowFocus: false,
		retry: retryTransportOnly,
	});

/** `keepPreviousData` keeps the previous page on screen while paging instead of flashing a skeleton. */
export const useTableRows = (
	client: DatabaseClient,
	query: RowsQuery,
): UseQueryResult<RowsPage, Error> =>
	useQuery({
		queryKey: studioQueryKeys.database.rows(client.id, query),
		queryFn: ({ signal }) => client.fetchRows(query, signal),
		placeholderData: keepPreviousData,
		staleTime: 5_000,
		retry: retryTransportOnly,
	});

/** An exact count is a full scan on a large table, so it runs only when the user asks for it. */
export const useTableRowCount = (
	client: DatabaseClient,
	query: RowsQuery,
	enabled: boolean,
): UseQueryResult<RowCount, Error> =>
	useQuery({
		queryKey: studioQueryKeys.database.count(client.id, query),
		queryFn: ({ signal }) => client.fetchRowCount(query, signal),
		enabled,
		staleTime: 60_000,
		refetchOnWindowFocus: false,
		retry: retryTransportOnly,
	});

/**
 * A mutation, not a query, because the same SQL can answer differently on each run.
 * `meta.surface: "inline"` skips the shared toast, since the console shows the failure in its results panel.
 */
export const useRunQuery = (
	client: DatabaseClient,
): UseMutationResult<QueryResult, Error, QueryRequest> =>
	useMutation({
		mutationKey: studioQueryKeys.database.query(client.id),
		mutationFn: (request: QueryRequest) => client.runQuery(request),
		meta: { surface: "inline" },
	});

/** Best-effort and silent on failure: the run itself comes back `cancelled` through {@link useRunQuery}. */
export const useCancelQuery = (
	client: DatabaseClient,
): UseMutationResult<CancelResult, Error, string> =>
	useMutation({
		mutationFn: (runId: string) => client.cancelQuery(runId),
		meta: { surface: "inline" },
	});

/** Instance-wide aggregates: cheap to serve a few seconds stale, expensive to recompute on every visit. */
export const useDomainOverview = (
	client: DomainClient,
): UseQueryResult<DomainOverview, Error> =>
	useQuery({
		queryKey: studioQueryKeys.domain.overview(client.id),
		queryFn: ({ signal }) => client.fetchOverview(signal),
		staleTime: 10_000,
		refetchInterval: 30_000,
		retry: retryTransportOnly,
	});

/** `keepPreviousData` stops cursor paging from flashing a skeleton. */
export const useCustomerList = (
	client: DomainClient,
	query: CustomerListQueryInput,
): UseQueryResult<CustomerList, Error> =>
	useQuery({
		queryKey: studioQueryKeys.domain.customers(client.id, query),
		queryFn: ({ signal }) => client.fetchCustomers(query, signal),
		placeholderData: keepPreviousData,
		staleTime: 5_000,
		retry: retryTransportOnly,
	});

export const useCustomer = (
	client: DomainClient,
	id: string,
	/** Off once the page has deleted this customer — see `useDeleteCustomer`. */
	enabled = true,
): UseQueryResult<CustomerDetail, Error> =>
	useQuery({
		queryKey: studioQueryKeys.domain.customer(client.id, id),
		queryFn: ({ signal }) => client.fetchCustomer(id, signal),
		enabled,
		staleTime: 5_000,
		retry: retryTransportOnly,
	});

/**
 * Writes drop the lane root because one write moves the counters, list pages and detail at once.
 * Nothing is written into the cache, since a write returns a summary and the detail entry holds more.
 */
export const useCreateCustomer = (
	client: DomainClient,
): UseMutationResult<CustomerSummary, Error, CustomerCreateInput> => {
	const queryClient = useQueryClient();
	return useMutation({
		mutationFn: (input: CustomerCreateInput) => client.createCustomer(input),
		// Returning the promise keeps `isPending` until the list is fresh, so the dialog closes onto the new row.
		onSuccess: () =>
			queryClient.invalidateQueries({
				queryKey: studioQueryKeys.domain.all(client.id),
			}),
	});
};

export const useUpdateCustomer = (
	client: DomainClient,
	id: string,
): UseMutationResult<CustomerSummary, Error, CustomerUpdateInput> => {
	const queryClient = useQueryClient();
	return useMutation({
		mutationFn: (input: CustomerUpdateInput) =>
			client.updateCustomer(id, input),
		onSuccess: () =>
			queryClient.invalidateQueries({
				queryKey: studioQueryKeys.domain.all(client.id),
			}),
	});
};

/** The detail page disables {@link useCustomer} on success, so the invalidation marks it stale without refetching a deleted id. */
export const useDeleteCustomer = (
	client: DomainClient,
): UseMutationResult<CustomerDeleted, Error, string> => {
	const queryClient = useQueryClient();
	return useMutation({
		mutationFn: (id: string) => client.deleteCustomer(id),
		onSuccess: () =>
			queryClient.invalidateQueries({
				queryKey: studioQueryKeys.domain.all(client.id),
			}),
	});
};

export const usePaymentIntentList = (
	client: DomainClient,
	query: PaymentIntentListQueryInput,
): UseQueryResult<PaymentIntentList, Error> =>
	useQuery({
		queryKey: studioQueryKeys.domain.paymentIntents(client.id, query),
		queryFn: ({ signal }) => client.listPaymentIntents(query, signal),
		placeholderData: keepPreviousData,
		staleTime: 5_000,
		retry: retryTransportOnly,
	});

export const usePaymentIntent = (
	client: DomainClient,
	id: string,
): UseQueryResult<PaymentIntentDetail, Error> =>
	useQuery({
		queryKey: studioQueryKeys.domain.paymentIntent(client.id, id),
		queryFn: ({ signal }) => client.getPaymentIntent(id, signal),
		staleTime: 5_000,
		retry: retryTransportOnly,
	});

export const useTransactionList = (
	client: DomainClient,
	query: TransactionListQueryInput,
): UseQueryResult<TransactionList, Error> =>
	useQuery({
		queryKey: studioQueryKeys.domain.transactions(client.id, query),
		queryFn: ({ signal }) => client.listTransactions(query, signal),
		placeholderData: keepPreviousData,
		staleTime: 5_000,
		retry: retryTransportOnly,
	});

export const useTransaction = (
	client: DomainClient,
	id: string,
): UseQueryResult<TransactionDetail, Error> =>
	useQuery({
		queryKey: studioQueryKeys.domain.transaction(client.id, id),
		queryFn: ({ signal }) => client.getTransaction(id, signal),
		staleTime: 5_000,
		retry: retryTransportOnly,
	});

export const useReceiptList = (
	client: DomainClient,
	query: ReceiptListQueryInput,
): UseQueryResult<ReceiptList, Error> =>
	useQuery({
		queryKey: studioQueryKeys.domain.receipts(client.id, query),
		queryFn: ({ signal }) => client.listReceipts(query, signal),
		placeholderData: keepPreviousData,
		staleTime: 5_000,
		retry: retryTransportOnly,
	});

export const useReceipt = (
	client: DomainClient,
	id: string,
): UseQueryResult<ReceiptDetail, Error> =>
	useQuery({
		queryKey: studioQueryKeys.domain.receipt(client.id, id),
		queryFn: ({ signal }) => client.getReceipt(id, signal),
		staleTime: 5_000,
		retry: retryTransportOnly,
	});

export const useEventList = (
	client: DomainClient,
	query: EventListQueryInput,
): UseQueryResult<EventList, Error> =>
	useQuery({
		queryKey: studioQueryKeys.domain.events(client.id, query),
		queryFn: ({ signal }) => client.listEvents(query, signal),
		placeholderData: keepPreviousData,
		staleTime: 5_000,
		retry: retryTransportOnly,
	});

export const useEvent = (
	client: DomainClient,
	id: string,
): UseQueryResult<EventDetail, Error> =>
	useQuery({
		queryKey: studioQueryKeys.domain.event(client.id, id),
		queryFn: ({ signal }) => client.getEvent(id, signal),
		staleTime: 5_000,
		retry: retryTransportOnly,
	});

export const useWebhookEndpointList = (
	client: DomainClient,
	query: WebhookEndpointListQueryInput,
): UseQueryResult<WebhookEndpointList, Error> =>
	useQuery({
		queryKey: studioQueryKeys.domain.webhookEndpoints(client.id, query),
		queryFn: ({ signal }) => client.listWebhookEndpoints(query, signal),
		placeholderData: keepPreviousData,
		staleTime: 5_000,
		retry: retryTransportOnly,
	});

export const useWebhookEndpoint = (
	client: DomainClient,
	id: string,
): UseQueryResult<WebhookEndpointDetail, Error> =>
	useQuery({
		queryKey: studioQueryKeys.domain.webhookEndpoint(client.id, id),
		queryFn: ({ signal }) => client.getWebhookEndpoint(id, signal),
		staleTime: 5_000,
		retry: retryTransportOnly,
	});

export const useDeliveryList = (
	client: DomainClient,
	query: DeliveryListQueryInput,
): UseQueryResult<DeliveryList, Error> =>
	useQuery({
		queryKey: studioQueryKeys.domain.deliveries(client.id, query),
		queryFn: ({ signal }) => client.listWebhookDeliveries(query, signal),
		placeholderData: keepPreviousData,
		staleTime: 5_000,
		retry: retryTransportOnly,
	});

export const useDelivery = (
	client: DomainClient,
	id: string,
): UseQueryResult<WebhookDeliveryDetail, Error> =>
	useQuery({
		queryKey: studioQueryKeys.domain.delivery(client.id, id),
		queryFn: ({ signal }) => client.getWebhookDelivery(id, signal),
		staleTime: 5_000,
		retry: retryTransportOnly,
	});

/** A retry touches the delivery, the event's counters and the endpoint's pages, so it drops the lane root. */
export const useRetryDelivery = (
	client: DomainClient,
): UseMutationResult<DeliverySummary, Error, string> => {
	const queryClient = useQueryClient();
	return useMutation({
		mutationFn: (id: string) => client.retryWebhookDelivery(id),
		onSuccess: () =>
			queryClient.invalidateQueries({
				queryKey: studioQueryKeys.domain.all(client.id),
			}),
	});
};

// Product writes drop the lane root: an archive also deactivates its prices, which show on other pages.

export const useProductList = (
	client: DomainClient,
	query: ProductListQueryInput,
): UseQueryResult<ProductList, Error> =>
	useQuery({
		queryKey: studioQueryKeys.domain.products(client.id, query),
		queryFn: ({ signal }) => client.listProducts(query, signal),
		placeholderData: keepPreviousData,
		staleTime: 5_000,
		retry: retryTransportOnly,
	});

export const useProduct = (
	client: DomainClient,
	id: string,
	/** Off once the page has deleted this product — see `useDeleteCustomer`. */
	enabled = true,
): UseQueryResult<ProductDetail, Error> =>
	useQuery({
		queryKey: studioQueryKeys.domain.product(client.id, id),
		queryFn: ({ signal }) => client.getProduct(id, signal),
		enabled,
		staleTime: 5_000,
		retry: retryTransportOnly,
	});

export const useCreateProduct = (
	client: DomainClient,
): UseMutationResult<ProductSummary, Error, ProductCreateInput> => {
	const queryClient = useQueryClient();
	return useMutation({
		mutationFn: (input: ProductCreateInput) => client.createProduct(input),
		onSuccess: () =>
			queryClient.invalidateQueries({
				queryKey: studioQueryKeys.domain.all(client.id),
			}),
	});
};

export const useUpdateProduct = (
	client: DomainClient,
	id: string,
): UseMutationResult<ProductSummary, Error, ProductUpdateInput> => {
	const queryClient = useQueryClient();
	return useMutation({
		mutationFn: (patch: ProductUpdateInput) => client.updateProduct(id, patch),
		onSuccess: () =>
			queryClient.invalidateQueries({
				queryKey: studioQueryKeys.domain.all(client.id),
			}),
	});
};

export const useArchiveProduct = (
	client: DomainClient,
	id: string,
): UseMutationResult<ProductSummary, Error, void> => {
	const queryClient = useQueryClient();
	return useMutation({
		mutationFn: () => client.archiveProduct(id),
		onSuccess: () =>
			queryClient.invalidateQueries({
				queryKey: studioQueryKeys.domain.all(client.id),
			}),
	});
};

export const useUnarchiveProduct = (
	client: DomainClient,
	id: string,
): UseMutationResult<ProductSummary, Error, void> => {
	const queryClient = useQueryClient();
	return useMutation({
		mutationFn: () => client.unarchiveProduct(id),
		onSuccess: () =>
			queryClient.invalidateQueries({
				queryKey: studioQueryKeys.domain.all(client.id),
			}),
	});
};

export const useDeleteProduct = (
	client: DomainClient,
): UseMutationResult<ProductDeleted, Error, string> => {
	const queryClient = useQueryClient();
	return useMutation({
		mutationFn: (id: string) => client.deleteProduct(id),
		onSuccess: () =>
			queryClient.invalidateQueries({
				queryKey: studioQueryKeys.domain.all(client.id),
			}),
	});
};

// Price writes drop the lane root: a price shows on its product and the prices list, and a `partial` create still counts.

export const usePriceList = (
	client: DomainClient,
	query: PriceListQueryInput,
): UseQueryResult<PriceList, Error> =>
	useQuery({
		queryKey: studioQueryKeys.domain.prices(client.id, query),
		queryFn: ({ signal }) => client.listPrices(query, signal),
		placeholderData: keepPreviousData,
		staleTime: 5_000,
		retry: retryTransportOnly,
	});

export const usePrice = (
	client: DomainClient,
	id: string,
): UseQueryResult<PriceDetail, Error> =>
	useQuery({
		queryKey: studioQueryKeys.domain.price(client.id, id),
		queryFn: ({ signal }) => client.getPrice(id, signal),
		staleTime: 5_000,
		retry: retryTransportOnly,
	});

export const useMeterList = (
	client: DomainClient,
	query: MeterListQueryInput,
): UseQueryResult<MeterList, Error> =>
	useQuery({
		queryKey: studioQueryKeys.domain.meters(client.id, query),
		queryFn: ({ signal }) => client.listMeters(query, signal),
		placeholderData: keepPreviousData,
		staleTime: 5_000,
		retry: retryTransportOnly,
	});

/**
 * Opts out of the shared toast because each caller reports what became of the price itself.
 * Invalidates even on failure, since a refused create can leave an archived price behind.
 */
export const useCreatePrice = (
	client: DomainClient,
): UseMutationResult<PriceCreateResult, Error, PriceCreateInputDraft> => {
	const queryClient = useQueryClient();
	return useMutation({
		mutationFn: (input: PriceCreateInputDraft) => client.createPrice(input),
		meta: { surface: "inline" },
		onSettled: () =>
			queryClient.invalidateQueries({
				queryKey: studioQueryKeys.domain.all(client.id),
			}),
	});
};

export const useUpdatePrice = (
	client: DomainClient,
	id: string,
): UseMutationResult<PriceSummary, Error, PriceUpdateInput> => {
	const queryClient = useQueryClient();
	return useMutation({
		mutationFn: (patch: PriceUpdateInput) => client.updatePrice(id, patch),
		onSuccess: () =>
			queryClient.invalidateQueries({
				queryKey: studioQueryKeys.domain.all(client.id),
			}),
	});
};

export const useArchivePrice = (
	client: DomainClient,
	id: string,
): UseMutationResult<PriceArchived, Error, void> => {
	const queryClient = useQueryClient();
	return useMutation({
		mutationFn: () => client.archivePrice(id),
		onSuccess: () =>
			queryClient.invalidateQueries({
				queryKey: studioQueryKeys.domain.all(client.id),
			}),
	});
};

// Discount writes drop the lane root: a delete takes it off its products', prices' and customers' pages.

export const useDiscountList = (
	client: DomainClient,
	query: DiscountListQueryInput,
): UseQueryResult<DiscountList, Error> =>
	useQuery({
		queryKey: studioQueryKeys.domain.discounts(client.id, query),
		queryFn: ({ signal }) => client.listDiscounts(query, signal),
		placeholderData: keepPreviousData,
		staleTime: 5_000,
		retry: retryTransportOnly,
	});

export const useDiscount = (
	client: DomainClient,
	id: string,
	/** Off once the page has deleted this discount — see `useDeleteCustomer`. */
	enabled = true,
): UseQueryResult<DiscountDetail, Error> =>
	useQuery({
		queryKey: studioQueryKeys.domain.discount(client.id, id),
		queryFn: ({ signal }) => client.getDiscount(id, signal),
		enabled,
		staleTime: 5_000,
		retry: retryTransportOnly,
	});

export const useCreateDiscount = (
	client: DomainClient,
): UseMutationResult<DiscountSummary, Error, DiscountCreateInputDraft> => {
	const queryClient = useQueryClient();
	return useMutation({
		mutationFn: (input: DiscountCreateInputDraft) =>
			client.createDiscount(input),
		// The create sheet shows the refusal, a taken code under the code box.
		meta: { surface: "inline" },
		onSuccess: () =>
			queryClient.invalidateQueries({
				queryKey: studioQueryKeys.domain.all(client.id),
			}),
	});
};

export const useUpdateDiscount = (
	client: DomainClient,
	id: string,
): UseMutationResult<DiscountSummary, Error, DiscountUpdateInput> => {
	const queryClient = useQueryClient();
	return useMutation({
		mutationFn: (patch: DiscountUpdateInput) =>
			client.updateDiscount(id, patch),
		onSuccess: () =>
			queryClient.invalidateQueries({
				queryKey: studioQueryKeys.domain.all(client.id),
			}),
	});
};

export const useDeleteDiscount = (
	client: DomainClient,
): UseMutationResult<DiscountDeleted, Error, string> => {
	const queryClient = useQueryClient();
	return useMutation({
		mutationFn: (id: string) => client.deleteDiscount(id),
		onSuccess: () =>
			queryClient.invalidateQueries({
				queryKey: studioQueryKeys.domain.all(client.id),
			}),
	});
};

// Writes drop the lane root, and so does a stale refusal, so the detail reloads into what the record allows now.
// `surface: "inline"` skips the shared toast for forms that show the refusal themselves.
const useDomainWrite = <TData, TVariables>(
	client: DomainClient,
	isStale: (error: Error) => boolean,
	mutationFn: (variables: TVariables) => Promise<TData>,
	surface?: "inline",
): UseMutationResult<TData, Error, TVariables> => {
	const queryClient = useQueryClient();
	const refresh = () =>
		queryClient.invalidateQueries({
			queryKey: studioQueryKeys.domain.all(client.id),
		});
	return useMutation({
		mutationFn,
		meta: surface === undefined ? undefined : { surface },
		onSuccess: refresh,
		onError: (error) => {
			if (isStale(error)) void refresh();
		},
	});
};

export const usePaymentMethodList = (
	client: DomainClient,
	query: PaymentMethodListQueryInput,
): UseQueryResult<PaymentMethodList, Error> =>
	useQuery({
		queryKey: studioQueryKeys.domain.paymentMethods(client.id, query),
		queryFn: ({ signal }) => client.listPaymentMethods(query, signal),
		placeholderData: keepPreviousData,
		staleTime: 5_000,
		retry: retryTransportOnly,
	});

export const usePaymentMethod = (
	client: DomainClient,
	id: string,
	/** Off once the page has deleted this method — see `useDeleteCustomer`. */
	enabled = true,
): UseQueryResult<PaymentMethodDetail, Error> =>
	useQuery({
		queryKey: studioQueryKeys.domain.paymentMethod(client.id, id),
		queryFn: ({ signal }) => client.getPaymentMethod(id, signal),
		enabled,
		staleTime: 5_000,
		retry: retryTransportOnly,
	});

export const useCreatePaymentMethod = (
	client: DomainClient,
): UseMutationResult<PaymentMethodDetail, Error, PaymentMethodCreateInput> =>
	useDomainWrite<PaymentMethodDetail, PaymentMethodCreateInput>(
		client,
		isStalePaymentMethodWrite,
		(input) => client.createPaymentMethod(input),
		"inline",
	);

export const useUpdatePaymentMethod = (
	client: DomainClient,
	id: string,
): UseMutationResult<PaymentMethodDetail, Error, PaymentMethodUpdateInput> =>
	useDomainWrite<PaymentMethodDetail, PaymentMethodUpdateInput>(
		client,
		isStalePaymentMethodWrite,
		(patch) => client.updatePaymentMethod(id, patch),
		"inline",
	);

export const useAttachPaymentMethod = (
	client: DomainClient,
	id: string,
): UseMutationResult<PaymentMethodDetail, Error, PaymentMethodAttachInput> =>
	useDomainWrite<PaymentMethodDetail, PaymentMethodAttachInput>(
		client,
		isStalePaymentMethodWrite,
		(input) => client.attachPaymentMethod(id, input),
		"inline",
	);

export const useDetachPaymentMethod = (
	client: DomainClient,
	id: string,
): UseMutationResult<PaymentMethodDetail, Error, void> =>
	useDomainWrite<PaymentMethodDetail, void>(
		client,
		isStalePaymentMethodWrite,
		() => client.detachPaymentMethod(id),
	);

/** The detail page disables {@link usePaymentMethod} on success, as with {@link useDeleteCustomer}. */
export const useDeletePaymentMethod = (
	client: DomainClient,
): UseMutationResult<PaymentMethodDeleted, Error, string> =>
	useDomainWrite<PaymentMethodDeleted, string>(
		client,
		isStalePaymentMethodWrite,
		(id) => client.deletePaymentMethod(id),
	);

export const useMakeDefaultPaymentMethod = (
	client: DomainClient,
): UseMutationResult<PaymentMethodDetail, Error, string> =>
	useDomainWrite<PaymentMethodDetail, string>(
		client,
		isStalePaymentMethodWrite,
		(id) => client.makeDefaultPaymentMethod(id),
	);

export const useBenefitList = (
	client: DomainClient,
	query: BenefitListQueryInput,
): UseQueryResult<BenefitList, Error> =>
	useQuery({
		queryKey: studioQueryKeys.domain.benefits(client.id, query),
		queryFn: ({ signal }) => client.listBenefits(query, signal),
		placeholderData: keepPreviousData,
		staleTime: 5_000,
		retry: retryTransportOnly,
	});

export const useBenefit = (
	client: DomainClient,
	id: string,
	/** Off once the page has deleted this benefit — see `useDeleteCustomer`. */
	enabled = true,
): UseQueryResult<BenefitDetail, Error> =>
	useQuery({
		queryKey: studioQueryKeys.domain.benefit(client.id, id),
		queryFn: ({ signal }) => client.getBenefit(id, signal),
		enabled,
		staleTime: 5_000,
		retry: retryTransportOnly,
	});

export const useBenefitGrantList = (
	client: DomainClient,
	query: BenefitGrantListQueryInput,
): UseQueryResult<BenefitGrantList, Error> =>
	useQuery({
		queryKey: studioQueryKeys.domain.benefitGrants(client.id, query),
		queryFn: ({ signal }) => client.listBenefitGrants(query, signal),
		placeholderData: keepPreviousData,
		staleTime: 5_000,
		retry: retryTransportOnly,
	});

export const useBenefitGrant = (
	client: DomainClient,
	id: string,
): UseQueryResult<BenefitGrantDetail, Error> =>
	useQuery({
		queryKey: studioQueryKeys.domain.benefitGrant(client.id, id),
		queryFn: ({ signal }) => client.getBenefitGrant(id, signal),
		staleTime: 5_000,
		retry: retryTransportOnly,
	});

export const useCreateBenefit = (
	client: DomainClient,
): UseMutationResult<BenefitDetail, Error, BenefitCreateInput> =>
	useDomainWrite<BenefitDetail, BenefitCreateInput>(
		client,
		isStaleBenefitWrite,
		(input) => client.createBenefit(input),
		"inline",
	);

export const useUpdateBenefit = (
	client: DomainClient,
	id: string,
): UseMutationResult<BenefitDetail, Error, BenefitUpdateInput> =>
	useDomainWrite<BenefitDetail, BenefitUpdateInput>(
		client,
		isStaleBenefitWrite,
		(patch) => client.updateBenefit(id, patch),
		"inline",
	);

/** Activate and Deactivate: the same update, refused through the shared toast instead of a form. */
export const useSetBenefitActive = (
	client: DomainClient,
	id: string,
): UseMutationResult<BenefitDetail, Error, boolean> =>
	useDomainWrite<BenefitDetail, boolean>(
		client,
		isStaleBenefitWrite,
		(active) => client.updateBenefit(id, { active }),
	);

/** The detail page disables {@link useBenefit} on success, as with {@link useDeleteCustomer}. */
export const useDeleteBenefit = (
	client: DomainClient,
): UseMutationResult<BenefitDeleted, Error, string> =>
	useDomainWrite<BenefitDeleted, string>(client, isStaleBenefitWrite, (id) =>
		client.deleteBenefit(id),
	);

/** Takes both ids so the benefit page and the product page share it. */
export type BenefitProductLink = { benefitId: string; productId: string };

export const useAttachBenefitProduct = (
	client: DomainClient,
): UseMutationResult<BenefitDetail, Error, BenefitProductLink> =>
	useDomainWrite<BenefitDetail, BenefitProductLink>(
		client,
		isStaleBenefitWrite,
		({ benefitId, productId }) =>
			client.attachBenefitProduct(benefitId, { productId }),
		"inline",
	);

export const useDetachBenefitProduct = (
	client: DomainClient,
): UseMutationResult<BenefitDetail, Error, BenefitProductLink> =>
	useDomainWrite<BenefitDetail, BenefitProductLink>(
		client,
		isStaleBenefitWrite,
		({ benefitId, productId }) =>
			client.detachBenefitProduct(benefitId, productId),
	);

export const useTestClockList = (
	client: DomainClient,
	query: TestClockListQueryInput,
): UseQueryResult<TestClockList, Error> =>
	useQuery({
		queryKey: studioQueryKeys.domain.testClocks(client.id, query),
		queryFn: ({ signal }) => client.listTestClocks(query, signal),
		placeholderData: keepPreviousData,
		staleTime: 5_000,
		retry: retryTransportOnly,
	});

/** False until the app answers, and while it reports test clocks off, so the nav never offers a page that refuses. */
export const useTestClocksEnabled = (
	client: DomainClient,
	/** Off until the connector answers its handshake, so an early failure does not hide the page for the session. */
	enabled: boolean,
): boolean => {
	const query = { limit: 1 };
	const probe = useQuery({
		queryKey: studioQueryKeys.domain.testClocks(client.id, query),
		queryFn: ({ signal }) => client.listTestClocks(query, signal),
		enabled,
		staleTime: 60_000,
		retry: retryTransportOnly,
	});
	return probe.data !== undefined && probe.error === null;
};

const ADVANCE_POLL_MS = 1_000;

/** Polls while the clock advances, then drops the lane root so pages show what the advance billed. */
export const useTestClock = (
	client: DomainClient,
	id: string,
	/** Off once the page has deleted this clock — see `useDeleteCustomer`. */
	enabled = true,
): UseQueryResult<TestClockDetail, Error> => {
	const queryClient = useQueryClient();
	const result = useQuery({
		queryKey: studioQueryKeys.domain.testClock(client.id, id),
		queryFn: ({ signal }) => client.getTestClock(id, signal),
		enabled,
		staleTime: 5_000,
		retry: retryTransportOnly,
		refetchInterval: (query) =>
			query.state.data?.clock.status === "ADVANCING" ? ADVANCE_POLL_MS : false,
	});
	const status = result.data?.clock.status;
	const previous = useRef(status);
	useEffect(() => {
		const was = previous.current;
		previous.current = status;
		if (was === "ADVANCING" && status !== undefined && status !== "ADVANCING") {
			void queryClient.invalidateQueries({
				queryKey: studioQueryKeys.domain.all(client.id),
			});
		}
	}, [status, client.id, queryClient]);
	return result;
};

export const useCreateTestClock = (
	client: DomainClient,
): UseMutationResult<TestClockSummary, Error, TestClockCreateInput> => {
	const queryClient = useQueryClient();
	return useMutation({
		mutationFn: (input: TestClockCreateInput) => client.createTestClock(input),
		onSuccess: () =>
			queryClient.invalidateQueries({
				queryKey: studioQueryKeys.domain.all(client.id),
			}),
	});
};

/**
 * The page shows a refusal beside the advance control, so it does not toast. A refusal for an
 * advance already running also refreshes, so the page starts polling the one in flight.
 */
export const useAdvanceTestClock = (
	client: DomainClient,
	id: string,
): UseMutationResult<TestClockSummary, Error, TestClockAdvanceInput> => {
	const queryClient = useQueryClient();
	const refresh = () =>
		queryClient.invalidateQueries({
			queryKey: studioQueryKeys.domain.all(client.id),
		});
	return useMutation({
		mutationFn: (input: TestClockAdvanceInput) =>
			client.advanceTestClock(id, input),
		meta: { surface: "inline" },
		onSuccess: refresh,
		onError: (error) => {
			if (
				error instanceof DomainLaneError &&
				error.code === "test_clock_advancing"
			) {
				void refresh();
			}
		},
	});
};

export const useDeleteTestClock = (
	client: DomainClient,
): UseMutationResult<TestClockDeleted, Error, string> => {
	const queryClient = useQueryClient();
	return useMutation({
		mutationFn: (id: string) => client.deleteTestClock(id),
		onSuccess: () =>
			queryClient.invalidateQueries({
				queryKey: studioQueryKeys.domain.all(client.id),
			}),
	});
};

export const useInvoiceList = (
	client: DomainClient,
	query: InvoiceListQueryInput,
): UseQueryResult<InvoiceList, Error> =>
	useQuery({
		queryKey: studioQueryKeys.domain.invoices(client.id, query),
		queryFn: ({ signal }) => client.listInvoices(query, signal),
		placeholderData: keepPreviousData,
		staleTime: 5_000,
		retry: retryTransportOnly,
	});

export const useInvoice = (
	client: DomainClient,
	id: string,
): UseQueryResult<InvoiceDetail, Error> =>
	useQuery({
		queryKey: studioQueryKeys.domain.invoice(client.id, id),
		queryFn: ({ signal }) => client.getInvoice(id, signal),
		staleTime: 5_000,
		retry: retryTransportOnly,
	});

export const useCreateInvoice = (
	client: DomainClient,
): UseMutationResult<InvoiceSummary, Error, InvoiceCreateInputDraft> =>
	useDomainWrite<InvoiceSummary, InvoiceCreateInputDraft>(
		client,
		isStaleInvoiceWrite,
		(input) => client.createInvoice(input),
	);

export const useUpdateInvoice = (
	client: DomainClient,
	id: string,
): UseMutationResult<InvoiceSummary, Error, InvoiceUpdateInput> =>
	useDomainWrite<InvoiceSummary, InvoiceUpdateInput>(
		client,
		isStaleInvoiceWrite,
		(patch) => client.updateInvoice(id, patch),
	);

export const useFinalizeInvoice = (
	client: DomainClient,
	id: string,
): UseMutationResult<InvoiceSummary, Error, void> =>
	useDomainWrite<InvoiceSummary, void>(client, isStaleInvoiceWrite, () =>
		client.finalizeInvoice(id),
	);

export const useVoidInvoice = (
	client: DomainClient,
	id: string,
): UseMutationResult<InvoiceSummary, Error, void> =>
	useDomainWrite<InvoiceSummary, void>(client, isStaleInvoiceWrite, () =>
		client.voidInvoice(id),
	);

export const useMarkInvoiceUncollectible = (
	client: DomainClient,
	id: string,
): UseMutationResult<InvoiceSummary, Error, void> =>
	useDomainWrite<InvoiceSummary, void>(client, isStaleInvoiceWrite, () =>
		client.markInvoiceUncollectible(id),
	);

export const useCreateInvoiceLine = (
	client: DomainClient,
	invoiceId: string,
): UseMutationResult<InvoiceLine, Error, InvoiceLineCreateInputDraft> =>
	useDomainWrite<InvoiceLine, InvoiceLineCreateInputDraft>(
		client,
		isStaleInvoiceWrite,
		(input) => client.createInvoiceLine(invoiceId, input),
	);

type LinePatch = { lineId: string; patch: InvoiceLineUpdateInput };

export const useUpdateInvoiceLine = (
	client: DomainClient,
	invoiceId: string,
): UseMutationResult<InvoiceLine, Error, LinePatch> =>
	useDomainWrite<InvoiceLine, LinePatch>(
		client,
		isStaleInvoiceWrite,
		({ lineId, patch }) => client.updateInvoiceLine(invoiceId, lineId, patch),
	);

export const useDeleteInvoiceLine = (
	client: DomainClient,
	invoiceId: string,
): UseMutationResult<InvoiceLineDeleted, Error, string> =>
	useDomainWrite<InvoiceLineDeleted, string>(
		client,
		isStaleInvoiceWrite,
		(lineId) => client.deleteInvoiceLine(invoiceId, lineId),
	);

export const useSubscriptionList = (
	client: DomainClient,
	query: SubscriptionListQueryInput,
): UseQueryResult<SubscriptionList, Error> =>
	useQuery({
		queryKey: studioQueryKeys.domain.subscriptions(client.id, query),
		queryFn: ({ signal }) => client.listSubscriptions(query, signal),
		placeholderData: keepPreviousData,
		staleTime: 5_000,
		retry: retryTransportOnly,
	});

export const useSubscription = (
	client: DomainClient,
	id: string,
): UseQueryResult<SubscriptionDetail, Error> =>
	useQuery({
		queryKey: studioQueryKeys.domain.subscription(client.id, id),
		queryFn: ({ signal }) => client.getSubscription(id, signal),
		staleTime: 5_000,
		retry: retryTransportOnly,
	});

export const useCancelSubscription = (
	client: DomainClient,
	id: string,
): UseMutationResult<
	SubscriptionCancelResult,
	Error,
	SubscriptionCancelInput
> =>
	useDomainWrite<SubscriptionCancelResult, SubscriptionCancelInput>(
		client,
		isStaleSubscriptionWrite,
		(input) => client.cancelSubscription(id, input),
	);

export const useKeepSubscription = (
	client: DomainClient,
	id: string,
): UseMutationResult<SubscriptionSummary, Error, void> =>
	useDomainWrite<SubscriptionSummary, void>(
		client,
		isStaleSubscriptionWrite,
		() => client.keepSubscription(id),
	);

export const usePauseSubscription = (
	client: DomainClient,
	id: string,
): UseMutationResult<SubscriptionSummary, Error, SubscriptionPauseInput> =>
	useDomainWrite<SubscriptionSummary, SubscriptionPauseInput>(
		client,
		isStaleSubscriptionWrite,
		(input) => client.pauseSubscription(id, input),
	);

export const useResumeSubscription = (
	client: DomainClient,
	id: string,
): UseMutationResult<SubscriptionSummary, Error, SubscriptionResumeInput> =>
	useDomainWrite<SubscriptionSummary, SubscriptionResumeInput>(
		client,
		isStaleSubscriptionWrite,
		(input) => client.resumeSubscription(id, input),
	);

export const useCheckoutSessionList = (
	client: DomainClient,
	query: CheckoutSessionListQueryInput,
): UseQueryResult<CheckoutSessionList, Error> =>
	useQuery({
		queryKey: studioQueryKeys.domain.checkoutSessions(client.id, query),
		queryFn: ({ signal }) => client.listCheckoutSessions(query, signal),
		placeholderData: keepPreviousData,
		staleTime: 5_000,
		retry: retryTransportOnly,
	});

export const useCheckoutSession = (
	client: DomainClient,
	id: string,
): UseQueryResult<CheckoutSessionDetail, Error> =>
	useQuery({
		queryKey: studioQueryKeys.domain.checkoutSession(client.id, id),
		queryFn: ({ signal }) => client.getCheckoutSession(id, signal),
		staleTime: 5_000,
		retry: retryTransportOnly,
	});

export const useCreateCheckoutSession = (
	client: DomainClient,
): UseMutationResult<
	CheckoutSessionSummary,
	Error,
	CheckoutSessionCreateInput
> =>
	useDomainWrite<CheckoutSessionSummary, CheckoutSessionCreateInput>(
		client,
		isStaleCheckoutSessionWrite,
		(input) => client.createCheckoutSession(input),
	);

export const useExpireCheckoutSession = (
	client: DomainClient,
	id: string,
): UseMutationResult<CheckoutSessionSummary, Error, void> =>
	useDomainWrite<CheckoutSessionSummary, void>(
		client,
		isStaleCheckoutSessionWrite,
		() => client.expireCheckoutSession(id),
	);

export const useMeter = (
	client: DomainClient,
	id: string,
): UseQueryResult<MeterDetail, Error> =>
	useQuery({
		queryKey: studioQueryKeys.domain.meter(client.id, id),
		queryFn: ({ signal }) => client.getMeter(id, signal),
		staleTime: 5_000,
		retry: retryTransportOnly,
	});

/** A null query skips the read rather than pausing it, so the key holds no stand-in query. */
export const useMeterUsage = (
	client: DomainClient,
	id: string,
	query: MeterUsageQuery | null,
): UseQueryResult<MeterUsage, Error> =>
	useQuery({
		queryKey: studioQueryKeys.domain.meterUsage(client.id, id, query),
		queryFn:
			query === null
				? skipToken
				: ({ signal }) => client.getMeterUsage(id, query, signal),
		staleTime: 5_000,
		retry: retryTransportOnly,
	});

export const useUsageEventList = (
	client: DomainClient,
	query: UsageEventListQueryInput,
): UseQueryResult<UsageEventList, Error> =>
	useQuery({
		queryKey: studioQueryKeys.domain.usageEvents(client.id, query),
		queryFn: ({ signal }) => client.listUsageEvents(query, signal),
		placeholderData: keepPreviousData,
		staleTime: 5_000,
		retry: retryTransportOnly,
	});

// No lane error means a stale meter, so these need no stale predicate; the shared toast explains refusals.
export const useCreateMeter = (
	client: DomainClient,
): UseMutationResult<MeterSummary, Error, MeterCreateInput> => {
	const queryClient = useQueryClient();
	return useMutation({
		mutationFn: (input: MeterCreateInput) => client.createMeter(input),
		onSuccess: () =>
			queryClient.invalidateQueries({
				queryKey: studioQueryKeys.domain.all(client.id),
			}),
	});
};

export const useUpdateMeter = (
	client: DomainClient,
	id: string,
): UseMutationResult<MeterSummary, Error, MeterUpdateInput> => {
	const queryClient = useQueryClient();
	return useMutation({
		mutationFn: (input: MeterUpdateInput) => client.updateMeter(id, input),
		onSuccess: () =>
			queryClient.invalidateQueries({
				queryKey: studioQueryKeys.domain.all(client.id),
			}),
	});
};

export const useCreateUsageEvent = (
	client: DomainClient,
): UseMutationResult<UsageEventSummary, Error, UsageEventCreateInput> => {
	const queryClient = useQueryClient();
	return useMutation({
		mutationFn: (input: UsageEventCreateInput) =>
			client.createUsageEvent(input),
		onSuccess: () =>
			queryClient.invalidateQueries({
				queryKey: studioQueryKeys.domain.all(client.id),
			}),
	});
};

// Live tails are streams: no cache or invalidation, just a capped buffer and a connection state.

export type StreamState = "connecting" | "open" | "reconnecting";

export const LOG_ROWS_MAX = 500;

/** The events strip is a nudge to refresh, not a feed to read. */
export const LIVE_EVENTS_MAX = 50;

type StreamHandle = {
	close(): void;
	done: Promise<StreamOutcome>;
};
type StreamOpen = (input: {
	lastEventId: string | null;
	signal: AbortSignal;
	onOpen: () => void;
	onFrame: (frame: SseFrame) => void;
}) => StreamHandle;

/** Reopens with backoff from the last frame id so the server resumes instead of replaying; any frame resets the backoff. */
const useSystemStream = (
	enabled: boolean,
	open: StreamOpen,
	onFrame: (frame: SseFrame) => void,
): { state: StreamState; retry: () => void } => {
	const [state, setState] = useState<StreamState>("connecting");
	// Bumping this reopens at once, for a manual Reconnect that skips the backoff.
	const [nonce, setNonce] = useState(0);

	useEffect(() => {
		if (!enabled) {
			// The chip shows the state the tail will have when switched back on.
			setState("connecting");
			return;
		}
		let cancelled = false;
		let handle: StreamHandle | null = null;
		let aborter: AbortController | null = null;
		let timer: number | undefined;
		let attempt = 0;
		let lastEventId: string | null = null;

		const openNow = (): void => {
			if (cancelled) return;
			setState("connecting");
			aborter = new AbortController();
			handle = open({
				lastEventId,
				signal: aborter.signal,
				onOpen: () => {
					if (!cancelled) setState("open");
				},
				onFrame: (frame) => {
					if (cancelled) return;
					attempt = 0;
					if (frame.id !== null) lastEventId = frame.id;
					onFrame(frame);
				},
			});
			void handle.done.then(() => {
				// `cancelled` covers every deliberate end, so reaching here means the tail died while still wanted.
				if (cancelled) return;
				setState("reconnecting");
				timer = window.setTimeout(openNow, nextBackoffMs(attempt));
				attempt += 1;
			});
		};

		openNow();
		return () => {
			cancelled = true;
			window.clearTimeout(timer);
			aborter?.abort();
			handle?.close();
		};
	}, [enabled, open, onFrame, nonce]);

	const retry = useCallback((): void => {
		setNonce((count) => count + 1);
	}, []);

	return { state, retry };
};

/**
 * A clear keeps `lastEventId` so a reopen does not replay the cleared rows.
 * A changed filter resets the buffer during render so old rows never paint under it.
 */
export const useLogStream = (
	query: LogStreamQueryInput,
	enabled: boolean,
): {
	state: StreamState;
	rows: Array<Record<string, unknown>>;
	lastEventId: string | null;
	retry: () => void;
	clear: () => void;
} => {
	const { session } = useSession();
	const encodedQuery = encodeLogStreamQuery(query);
	const clientId = session?.client.id;
	const baseUrl = session?.client.baseUrl;
	const token = session?.pairing.token;
	// A new object with the same wire query/connector is still the same tail.
	const scope = useMemo(
		() => ({ clientId, baseUrl, token, query: encodedQuery }),
		[clientId, baseUrl, token, encodedQuery],
	);
	const [buffer, setBuffer] = useState<{
		scope: typeof scope;
		rows: Array<Record<string, unknown>>;
		lastEventId: string | null;
	}>(() => ({ scope, rows: [], lastEventId: null }));
	if (buffer.scope !== scope) {
		setBuffer({ scope, rows: [], lastEventId: null });
	}

	// A ref so a frame never tears the stream down; it names its scope so a new filter never resumes from the old id.
	const resume = useRef<{ scope: typeof scope; id: string } | null>(null);

	// `connected` is the opening sentinel, never a row.
	const onFrame = useCallback(
		(frame: SseFrame): void => {
			if (frame.event !== "log") return;
			if (typeof frame.data !== "object" || frame.data === null) return;
			// SAFETY: the guard proves `data` is a non-null JSON object, whose keys are strings.
			const record = frame.data as Record<string, unknown>;
			const id = frame.id;
			if (id !== null) resume.current = { scope, id };
			setBuffer((current) =>
				current.scope !== scope
					? current
					: {
							scope,
							rows: appendCapped(current.rows, record, LOG_ROWS_MAX),
							lastEventId: id ?? current.lastEventId,
						},
			);
		},
		[scope],
	);

	const open = useCallback<StreamOpen>(
		({ lastEventId: resumeId, signal, onOpen, onFrame: forward }) => {
			if (scope.baseUrl === undefined || scope.token === undefined) {
				throw new Error("studio: the system streams require a paired session");
			}
			const seen =
				resume.current !== null && resume.current.scope === scope
					? resume.current.id
					: null;
			return openSystemStream({
				baseUrl: scope.baseUrl,
				token: scope.token,
				path: LOGS_STREAM_PATH,
				query: scope.query,
				lastEventId: resumeId ?? seen ?? undefined,
				signal,
				onOpen,
				onFrame: forward,
			});
		},
		[scope],
	);

	const { state, retry } = useSystemStream(enabled, open, onFrame);

	const clear = useCallback((): void => {
		setBuffer((current) => ({ ...current, rows: [] }));
	}, []);

	return {
		state,
		rows: buffer.rows,
		lastEventId: buffer.lastEventId,
		retry,
		clear,
	};
};

/** The bus keeps no buffer, so this tail cannot resume. */
export const useEventTail = (
	query: EventStreamQueryInput,
	enabled: boolean,
): { state: StreamState; events: RuntimeEventFrame[]; clear: () => void } => {
	const { session } = useSession();
	const encodedQuery = encodeEventStreamQuery(query);
	const clientId = session?.client.id;
	const baseUrl = session?.client.baseUrl;
	const token = session?.pairing.token;
	// A new object with the same wire query/connector is still the same tail.
	const scope = useMemo(
		() => ({ clientId, baseUrl, token, query: encodedQuery }),
		[clientId, baseUrl, token, encodedQuery],
	);
	const [buffer, setBuffer] = useState<{
		scope: typeof scope;
		events: RuntimeEventFrame[];
	}>(() => ({ scope, events: [] }));
	// Reset during render so a changed filter never paints the previous tail; pausing keeps this scope.
	if (buffer.scope !== scope) setBuffer({ scope, events: [] });

	// A frame that does not fit the schema is dropped rather than rendered half-shaped.
	const onFrame = useCallback(
		(frame: SseFrame): void => {
			if (frame.event !== "event") return;
			const parsed = runtimeEventFrameSchema.safeParse(frame.data);
			if (!parsed.success) return;
			setBuffer((current) =>
				current.scope !== scope
					? current
					: {
							scope,
							events: appendCapped(
								current.events,
								parsed.data,
								LIVE_EVENTS_MAX,
							),
						},
			);
		},
		[scope],
	);

	const open = useCallback<StreamOpen>(
		({ signal, onOpen, onFrame: forward }) => {
			if (scope.baseUrl === undefined || scope.token === undefined) {
				throw new Error("studio: the system streams require a paired session");
			}
			return openSystemStream({
				baseUrl: scope.baseUrl,
				token: scope.token,
				path: EVENTS_STREAM_PATH,
				query: scope.query,
				signal,
				onOpen,
				onFrame: forward,
			});
		},
		[scope],
	);

	const { state } = useSystemStream(enabled, open, onFrame);

	const clear = useCallback((): void => {
		setBuffer((current) => ({ scope: current.scope, events: [] }));
	}, []);

	return { state, events: buffer.events, clear };
};
