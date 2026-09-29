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
	SubscriptionCancelInput,
	SubscriptionCancelResult,
	SubscriptionDetail,
	SubscriptionList,
	SubscriptionListQueryInput,
	SubscriptionPauseInput,
	SubscriptionResumeInput,
	SubscriptionSummary,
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
	isStaleCheckoutSessionWrite,
	isStaleInvoiceWrite,
	isStaleSubscriptionWrite,
} from "./domain-errors";
import type { SseFrame, StreamOutcome } from "./system-client";
import { appendCapped, nextBackoffMs, openSystemStream } from "./system-client";

/**
 * Invalidation roots live beside the leaf keys so a mutation can drop every
 * variant of a resource at once.
 */
export const studioQueryKeys = {
	// Keyed by pairing: a new connector run must not read a previous run's
	// cached error or identity.
	handshake: (clientId: string): string[] => ["handshake", clientId],
	database: {
		/** Root for the lane: invalidating this drops schema, rows and counts. */
		all: (clientId: string): unknown[] => ["database", clientId],
		schema: (clientId: string): unknown[] => ["database", clientId, "schema"],
		rows: (clientId: string, query: RowsQuery): unknown[] => [
			"database",
			clientId,
			"rows",
			query,
		],
		// Keyed by the filters too, not the table alone: a filtered count and
		// the table's total are different numbers and must not share an entry.
		count: (clientId: string, query: RowsQuery): unknown[] => [
			"database",
			clientId,
			"count",
			{ schema: query.schema, table: query.table, filters: query.filters },
		],
		/** Runs are mutations; this is the root a run invalidates nothing of. */
		query: (clientId: string): unknown[] => ["database", clientId, "query"],
	},
	domain: {
		/** Root for the lane: invalidating this drops counters and customers. */
		all: (clientId: string): unknown[] => ["domain", clientId],
		overview: (clientId: string): unknown[] => ["domain", clientId, "overview"],
		// The cursor is part of the key: two pages of the same filter are two
		// different answers, and stepping back must hit the entry it left.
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
		// Every list keys on its whole query object, so a filtered page and an
		// unfiltered one never share an entry, and each detail owns its id leaf.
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
	},
};

/**
 * Neither a dead connector nor a lane error the server named on purpose is a
 * transient failure: both are screens the user has to act on, so retrying
 * them behind the user's back only delays the explanation.
 */
const retryTransportOnly = (failureCount: number, error: Error): boolean =>
	error instanceof ConnectorError ||
	error instanceof DatabaseLaneError ||
	error instanceof DomainLaneError
		? false
		: failureCount < 1;

export const useHandshake = (
	client: ConnectorClient,
): UseQueryResult<Handshake, Error> =>
	useQuery({
		queryKey: studioQueryKeys.handshake(client.id),
		queryFn: ({ signal }) => client.handshake(signal),
		// The handshake is fixed for a connector run; refetching it only tells
		// us whether the connector is still alive, which the 15s poll covers.
		staleTime: Number.POSITIVE_INFINITY,
		refetchInterval: 15_000,
		// A stale token or a dead connector is a UI state, not a transient
		// error worth retrying behind the user's back.
		retry: (failureCount, error) =>
			error instanceof ConnectorError ? false : failureCount < 1,
	});

/**
 * The schema is stable for a connector run in every practical sense — a
 * migration during a session is the exception — so it is cached for a minute
 * and otherwise refreshed on demand from the explorer's refresh action.
 */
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

/**
 * `keepPreviousData` is what makes paging and sorting feel like a table
 * instead of a page load: the previous page stays on screen (dimmed by the
 * grid's `isFetching`) rather than collapsing to a skeleton on every step.
 */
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

/**
 * An exact count is a full scan on a large table, so it never runs with the
 * page: the footer asks for it only when the user presses the count button.
 */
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
 * A run is a mutation because it is not idempotent in the way a cache entry
 * needs: the same SQL at two moments is two answers, `now()` moves, and a
 * second press of Run must reach the database rather than replay a cached
 * page. It invalidates nothing — reading cannot have changed a row.
 *
 * `meta.surface` is what keeps the app-wide mutation toast off this one: the
 * console puts a failed run in the results panel, where the reader is
 * already looking, and a toast saying the same thing in the domain lane's
 * words would be a second, wrong surface.
 */
export const useRunQuery = (
	client: DatabaseClient,
): UseMutationResult<QueryResult, Error, QueryRequest> =>
	useMutation({
		mutationKey: studioQueryKeys.database.query(client.id),
		mutationFn: (request: QueryRequest) => client.runQuery(request),
		meta: { surface: "inline" },
	});

/**
 * Cancellation is best-effort and its answer is a fact, not a state: the run
 * itself comes back as `cancelled` (499) through {@link useRunQuery}, which
 * is the error the panel shows. A failure to cancel is silent on purpose —
 * the run is already finishing either way.
 */
export const useCancelQuery = (
	client: DatabaseClient,
): UseMutationResult<CancelResult, Error, string> =>
	useMutation({
		mutationFn: (runId: string) => client.cancelQuery(runId),
		meta: { surface: "inline" },
	});

/**
 * The counters are aggregates over the whole instance: cheap to be a few
 * seconds stale, expensive to recompute on every navigation back to the
 * dashboard. The poll keeps an open dashboard roughly live without making
 * the page feel like it reloads.
 */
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

/**
 * `keepPreviousData` is what keeps cursor paging from flashing: the page the
 * reader is looking at stays put (dimmed by the grid's `isFetching`) while
 * the next cursor resolves, instead of collapsing to a skeleton every step.
 */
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
 * Every write drops the whole lane root rather than a leaf key: a customer
 * write moves the overview's counter, list pages and its own detail entry at
 * once. Nothing is written through into the cache, because a write answers a
 * `CustomerSummary` while the detail entry holds a richer `CustomerDetail`.
 * Failures become the shared toast in `app.tsx`'s `MutationCache`.
 */
export const useCreateCustomer = (
	client: DomainClient,
): UseMutationResult<CustomerSummary, Error, CustomerCreateInput> => {
	const queryClient = useQueryClient();
	return useMutation({
		mutationFn: (input: CustomerCreateInput) => client.createCustomer(input),
		// Returning the promise keeps `isPending` true until the list is fresh,
		// so the dialog closes onto a page that already has the new row.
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

/**
 * The deleted customer's own entry is inside the root this invalidates, so
 * the page that is showing it would refetch an id the lane now answers
 * `unknown_customer` for. That is why {@link useCustomer} takes `enabled`:
 * the detail page switches its read off the moment the delete succeeds, and a
 * disabled query is marked stale by an invalidation without being refetched.
 */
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

/**
 * A retried delivery changes the delivery itself, the event's delivery
 * counters and possibly the endpoint's next page — the lane root drop is
 * the established answer to "which of those went stale".
 */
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

// Every product write drops the lane root for `useCreateCustomer`'s reasons:
// an archive also deactivates the product's prices, which show on the prices
// list and on every price detail, so no narrower key is honest.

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

// Every price write drops the lane root: a price shows inline on its product
// (as the default) and on the prices list, and a create may also move the
// product's default. A `partial` create is still a success, so it
// invalidates too.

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
 * A price create, for Add price, Duplicate and a product create's first
 * price. Opted out of the shared failure toast, because every caller says
 * what became of the price itself:
 * - The price sheet shows the lane's refusal inline. After a refused tier
 *   table the price exists, archived, and the toast would say nothing was
 *   saved. The sheet raises the toast itself for every other failure.
 * - The product create lands on the product's page, which opens with an
 *   alert saying the price did not finish. A toast would say it twice.
 *
 * The lane is read again whether or not the create worked: a failure can
 * still leave an archived price behind, and a product's list row and
 * detail change with its first price.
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

// Every discount write drops the lane root: a discount lists its products,
// prices and customers, and a delete takes it off every one of their pages.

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

// An invoice or subscription write drops the lane root: it moves the list,
// the customer's related cards and the detail at once, and a subscription
// cancel can credit an invoice. A write refused because the record moved on
// under the page (`isStale`) drops it too, so the detail reloads into what
// the record allows now.
const useDomainWrite = <TData, TVariables>(
	client: DomainClient,
	isStale: (error: Error) => boolean,
	mutationFn: (variables: TVariables) => Promise<TData>,
): UseMutationResult<TData, Error, TVariables> => {
	const queryClient = useQueryClient();
	const refresh = () =>
		queryClient.invalidateQueries({
			queryKey: studioQueryKeys.domain.all(client.id),
		});
	return useMutation({
		mutationFn,
		onSuccess: refresh,
		onError: (error) => {
			if (isStale(error)) void refresh();
		},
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

/**
 * No customer picked is no read, not a paused one, so the key carries no
 * stand-in query. The last figures stay up while a period is being retyped.
 */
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
		placeholderData: keepPreviousData,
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

// No lane code means the meter moved under the page, so these need no stale
// predicate; the shared mutation toast explains every refusal. Dropping
// `domain.all` also refetches the events list and any open usage figures.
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

// The system lane's live tails are streams, not queries: no cache and no
// invalidation, just a buffer capped in place and a connection state the
// page's chip renders.

export type StreamState = "connecting" | "open" | "reconnecting";

/** The logs tail keeps half a screen of history; replay tops it up. */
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

/**
 * Both tails share one spine: open, hand every frame onward, and when the
 * stream ends while still wanted, reopen it with backoff carrying the last
 * seen frame id so the server resumes instead of replaying. Any frame resets
 * the backoff — a frame is proof the connection is alive.
 */
const useSystemStream = (
	enabled: boolean,
	open: StreamOpen,
	onFrame: (frame: SseFrame) => void,
): { state: StreamState; retry: () => void } => {
	const [state, setState] = useState<StreamState>("connecting");
	// Bumping this tears the effect down and reopens immediately — the
	// manual "Reconnect" that does not wait out the backoff.
	const [nonce, setNonce] = useState(0);

	useEffect(() => {
		if (!enabled) {
			// A disabled tail is neither open nor reconnecting; the chip shows
			// the state it will have the moment it is switched back on.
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
				// `cancelled` covers every deliberate end — unmount, a disabled
				// toggle, a changed query — so reaching here means the tail died
				// while still wanted: reconnect.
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
 * The logger's tail: replay plus live, filtered server-side. `rows` is the
 * capped buffer and `lastEventId` the resume point a reopen carries (and a
 * clear keeps, so the cleared history is not replayed back over the empty
 * buffer).
 *
 * The buffer belongs to one scope — a connector and a wire query. A changed
 * filter is a new scope and starts empty, reset during render so the previous
 * filter's rows never paint under the new one. Pausing keeps the scope: the
 * resumed stream carries the last id seen, so the server replays only what
 * arrived after it instead of the whole buffer again.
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

	// The resume point read when a stream opens. It is a ref, not a
	// dependency of `open`, so a frame never tears the stream down; it names
	// its scope so a new filter never resumes from the old filter's id.
	const resume = useRef<{ scope: typeof scope; id: string } | null>(null);

	// Only `log` frames carry a record; `connected` is the sentinel that
	// opens the stream and never a row.
	const onFrame = useCallback(
		(frame: SseFrame): void => {
			if (frame.event !== "log") return;
			if (typeof frame.data !== "object" || frame.data === null) return;
			// SAFETY: the guard above proves `data` is a non-null object, and a
			// JSON object's own properties are string-keyed by construction —
			// the record shape the logs page indexes into.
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

/**
 * The runtime bus's live tail: a nudge that new events exist, capped at a
 * strip's worth. There is no resumption half — the bus keeps no buffer.
 */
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
	// Reset during render so a changed filter cannot paint the previous tail,
	// even before effect cleanup runs. Pausing retains this scope's history.
	if (buffer.scope !== scope) setBuffer({ scope, events: [] });

	// A runtime frame that does not fit the structural schema has nothing a
	// strip can show: it is dropped rather than rendered half-shaped.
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
