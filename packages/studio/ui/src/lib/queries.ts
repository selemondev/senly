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
	BenefitUpdateInput,
	CheckoutSessionCreateInput,
	CheckoutSessionDetail,
	CheckoutSessionList,
	CheckoutSessionListQueryInput,
	CheckoutSessionSummary,
	CreditNoteCreateInput,
	CreditNoteDetail,
	CreditNoteList,
	CreditNoteListQueryInput,
	PaymentLinkList,
	PaymentLinkListQueryInput,
	CustomerBalanceTransaction,
	CustomerBalanceTransactionCreateInput,
	CustomerBalanceTransactionList,
	CustomerBalanceTransactionListQueryInput,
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
	DomainOverview,
	EventDetail,
	EventList,
	EventListQueryInput,
	GithubRepositoryList,
	InflowReconciliation,
	InflowReconciliationQueryInput,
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
	isStaleBalanceWrite,
	isStaleBenefitWrite,
	isStaleCheckoutSessionWrite,
	isStaleCreditNoteWrite,
	isStaleInvoiceWrite,
	isStalePaymentMethodWrite,
	isStalePayoutWrite,
	isStaleX402Keep,
	isStaleReceiptCredit,
	isStaleRefundWrite,
	isStaleSubscriptionWrite,
} from "./domain-errors";
import { download } from "./download";
import { JobsLaneError } from "./jobs-client";
import type { SseFrame, StreamOutcome } from "./system-client";
import { appendCapped, nextBackoffMs, openSystemStream } from "./system-client";

export const studioQueryKeys = {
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
		providerReport: (clientId: string): unknown[] => [
			"domain",
			clientId,
			"provider-report",
		],
		mrrReport: (clientId: string, query: ReportQueryInput): unknown[] => [
			"domain",
			clientId,
			"mrr-report",
			query,
		],
		revenueReport: (clientId: string, query: ReportQueryInput): unknown[] => [
			"domain",
			clientId,
			"revenue-report",
			query,
		],
		inflowReconciliation: (
			clientId: string,
			query: InflowReconciliationQueryInput,
		): unknown[] => ["domain", clientId, "inflow-reconciliation", query],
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
		customerState: (clientId: string, id: string): unknown[] => [
			"domain",
			clientId,
			"customerState",
			id,
		],
		customerBalanceTransactions: (
			clientId: string,
			id: string,
			query: CustomerBalanceTransactionListQueryInput,
		): unknown[] => ["domain", clientId, "customerBalance", id, query],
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
		refund: (clientId: string, id: string): unknown[] => [
			"domain",
			clientId,
			"refund",
			id,
		],
		callbacks: (
			clientId: string,
			query: ProviderCallbackListQueryInput,
		): unknown[] => ["domain", clientId, "callbacks", query],
		callback: (clientId: string, id: string): unknown[] => [
			"domain",
			clientId,
			"callback",
			id,
		],
		correlation: (clientId: string, term: string): unknown[] => [
			"domain",
			clientId,
			"correlation",
			term,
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
		githubRepositories: (clientId: string): unknown[] => [
			"domain",
			clientId,
			"github-repositories",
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
		webhookEndpointSecret: (clientId: string, id: string): unknown[] => [
			"domain",
			clientId,
			"webhookEndpointSecret",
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
		creditNotes: (
			clientId: string,
			query: CreditNoteListQueryInput,
		): unknown[] => ["domain", clientId, "creditNotes", query],
		creditNote: (clientId: string, id: string): unknown[] => [
			"domain",
			clientId,
			"creditNote",
			id,
		],
		payouts: (clientId: string, query: PayoutListQueryInput): unknown[] => [
			"domain",
			clientId,
			"payouts",
			query,
		],
		payout: (clientId: string, id: string): unknown[] => [
			"domain",
			clientId,
			"payout",
			id,
		],
		x402Payments: (
			clientId: string,
			query: X402PaymentListQueryInput,
		): unknown[] => ["domain", clientId, "x402Payments", query],
		x402Payment: (clientId: string, id: string): unknown[] => [
			"domain",
			clientId,
			"x402Payment",
			id,
		],
		x402Facilitator: (clientId: string): unknown[] => [
			"domain",
			clientId,
			"x402-facilitator",
		],
		payoutBalance: (clientId: string): unknown[] => [
			"domain",
			clientId,
			"payout-balance",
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
		paymentLinks: (
			clientId: string,
			query: PaymentLinkListQueryInput,
		): unknown[] => ["domain", clientId, "payment-links", query],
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
		staleTime: Number.POSITIVE_INFINITY,
		refetchInterval: 15_000,
		retry: (failureCount, error) =>
			error instanceof ConnectorError ? false : failureCount < 1,
	});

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

export const useTableRows = (
	client: DatabaseClient,
	query: RowsQuery,
	enabled = true,
): UseQueryResult<RowsPage, Error> =>
	useQuery({
		queryKey: studioQueryKeys.database.rows(client.id, query),
		enabled,
		queryFn: ({ signal }) => client.fetchRows(query, signal),
		placeholderData: keepPreviousData,
		staleTime: 5_000,
		retry: retryTransportOnly,
	});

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

export type MutationSurface = "inline" | "toast" | "caller";

declare module "@tanstack/react-query" {
	interface Register {
		mutationMeta: {
			surface?: MutationSurface;
			shown?: { current: boolean };
		};
	}
}

const useDomainWrite = <TData, TVariables>(
	client: DomainClient,
	surface: MutationSurface,
	mutationFn: (variables: TVariables) => Promise<TData>,
	isStale: (error: Error) => boolean = () => false,
): UseMutationResult<TData, Error, TVariables> => {
	const queryClient = useQueryClient();
	const shown = useRef(false);
	useEffect(() => {
		shown.current = true;
		return () => {
			shown.current = false;
		};
	}, []);
	const refresh = () =>
		queryClient.invalidateQueries({
			queryKey: studioQueryKeys.domain.all(client.id),
		});
	return useMutation({
		mutationFn,
		meta: { surface, shown },
		onSuccess: refresh,
		onError: (error) => {
			if (isStale(error)) void refresh();
		},
	});
};

export const useRunQuery = (
	client: DatabaseClient,
): UseMutationResult<QueryResult, Error, QueryRequest> =>
	useMutation({
		mutationKey: studioQueryKeys.database.query(client.id),
		mutationFn: (request: QueryRequest) => client.runQuery(request),
		meta: { surface: "inline" },
	});

export const useCancelQuery = (
	client: DatabaseClient,
): UseMutationResult<CancelResult, Error, string> =>
	useMutation({
		mutationFn: (runId: string) => client.cancelQuery(runId),
		meta: { surface: "inline" },
	});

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

export const useProviderReport = (
	client: DomainClient,
): UseQueryResult<ProvidersReportView, Error> =>
	useQuery({
		queryKey: studioQueryKeys.domain.providerReport(client.id),
		queryFn: ({ signal }) => client.getProviderReport(signal),
		staleTime: 30_000,
		retry: retryTransportOnly,
	});

export const useMrrReport = (
	client: DomainClient,
	query: ReportQueryInput,
): UseQueryResult<MrrReport, Error> =>
	useQuery({
		queryKey: studioQueryKeys.domain.mrrReport(client.id, query),
		queryFn: ({ signal }) => client.getMrrReport(query, signal),
		placeholderData: keepPreviousData,
		staleTime: 10_000,
		retry: retryTransportOnly,
	});

export const useRevenueReport = (
	client: DomainClient,
	query: ReportQueryInput,
): UseQueryResult<RevenueReport, Error> =>
	useQuery({
		queryKey: studioQueryKeys.domain.revenueReport(client.id, query),
		queryFn: ({ signal }) => client.getRevenueReport(query, signal),
		placeholderData: keepPreviousData,
		staleTime: 10_000,
		retry: retryTransportOnly,
	});

export const useInflowReconciliation = (
	client: DomainClient,
	query: InflowReconciliationQueryInput,
): UseQueryResult<InflowReconciliation, Error> =>
	useQuery({
		queryKey: studioQueryKeys.domain.inflowReconciliation(client.id, query),
		queryFn: ({ signal }) => client.getInflowReconciliation(query, signal),
		placeholderData: keepPreviousData,
		staleTime: 10_000,
		retry: retryTransportOnly,
	});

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
	enabled = true,
): UseQueryResult<CustomerDetail, Error> =>
	useQuery({
		queryKey: studioQueryKeys.domain.customer(client.id, id),
		queryFn: ({ signal }) => client.fetchCustomer(id, signal),
		enabled,
		staleTime: 5_000,
		retry: retryTransportOnly,
	});

export const useCustomerState = (
	client: DomainClient,
	id: string,
	enabled = true,
): UseQueryResult<CustomerState, Error> =>
	useQuery({
		queryKey: studioQueryKeys.domain.customerState(client.id, id),
		queryFn: ({ signal }) => client.fetchCustomerState(id, signal),
		enabled,
		staleTime: 5_000,
		refetchInterval: 30_000,
		retry: retryTransportOnly,
	});

export const useCreateCustomer = (
	client: DomainClient,
	surface: MutationSurface,
): UseMutationResult<CustomerSummary, Error, CustomerCreateInput> =>
	useDomainWrite(client, surface, (input: CustomerCreateInput) =>
		client.createCustomer(input),
	);

export const useUpdateCustomer = (
	client: DomainClient,
	id: string,
	surface: MutationSurface,
): UseMutationResult<CustomerSummary, Error, CustomerUpdateInput> =>
	useDomainWrite(client, surface, (input: CustomerUpdateInput) =>
		client.updateCustomer(id, input),
	);

export const useDeleteCustomer = (
	client: DomainClient,
): UseMutationResult<CustomerDeleted, Error, string> =>
	useDomainWrite(client, "toast", (id: string) => client.deleteCustomer(id));

export const useCustomerBalanceTransactions = (
	client: DomainClient,
	customerId: string,
	query: CustomerBalanceTransactionListQueryInput,
	enabled = true,
): UseQueryResult<CustomerBalanceTransactionList, Error> =>
	useQuery({
		queryKey: studioQueryKeys.domain.customerBalanceTransactions(
			client.id,
			customerId,
			query,
		),
		queryFn: ({ signal }) =>
			client.listCustomerBalanceTransactions(customerId, query, signal),
		enabled,
		placeholderData: keepPreviousData,
		staleTime: 5_000,
		retry: retryTransportOnly,
	});

export const useCreateCustomerBalanceTransaction = (
	client: DomainClient,
	customerId: string,
	surface: MutationSurface,
): UseMutationResult<
	CustomerBalanceTransaction,
	Error,
	CustomerBalanceTransactionCreateInput
> =>
	useDomainWrite(
		client,
		surface,
		(input: CustomerBalanceTransactionCreateInput) =>
			client.createCustomerBalanceTransaction(customerId, input),
		isStaleBalanceWrite,
	);

export const useCreditReceipt = (
	client: DomainClient,
	id: string,
	surface: MutationSurface,
): UseMutationResult<ReceiptDetail, Error, ReceiptCreditInput> =>
	useDomainWrite(
		client,
		surface,
		(input: ReceiptCreditInput) => client.creditReceipt(id, input),
		isStaleReceiptCredit,
	);

export const useResolveReceipt = (
	client: DomainClient,
	id: string,
	surface: MutationSurface,
): UseMutationResult<ReceiptDetail, Error, ReceiptResolveInput> =>
	useDomainWrite(
		client,
		surface,
		(input: ReceiptResolveInput) => client.resolveReceipt(id, input),
		isStaleReceiptCredit,
	);

export const useReassignReceiptCredit = (
	client: DomainClient,
	id: string,
	surface: MutationSurface,
): UseMutationResult<ReceiptDetail, Error, ReceiptReassignCreditInput> =>
	useDomainWrite(
		client,
		surface,
		(input: ReceiptReassignCreditInput) =>
			client.reassignReceiptCredit(id, input),
		isStaleReceiptCredit,
	);

const PAYMENT_INTENT_POLL_MS = 3_000;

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
		refetchInterval: (current) =>
			current.state.data?.data.some(
				(intent) =>
					intent.status === "PROCESSING" && !intent.needsReconciliation,
			)
				? PAYMENT_INTENT_POLL_MS
				: false,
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

export const useRefund = (
	client: DomainClient,
	id: string,
): UseQueryResult<RefundDetail, Error> =>
	useQuery({
		queryKey: studioQueryKeys.domain.refund(client.id, id),
		queryFn: ({ signal }) => client.getRefund(id, signal),
		staleTime: 5_000,
		retry: retryTransportOnly,
	});

export const useCreateRefund = (
	client: DomainClient,
	surface: MutationSurface,
): UseMutationResult<RefundDetail, Error, RefundCreateInput> =>
	useDomainWrite(
		client,
		surface,
		(input: RefundCreateInput) => client.createRefund(input),
		isStaleRefundWrite,
	);

export const useProcessRefund = (
	client: DomainClient,
	id: string,
): UseMutationResult<RefundDetail, Error, void> =>
	useDomainWrite(
		client,
		"toast",
		() => client.processRefund(id),
		isStaleRefundWrite,
	);

export const useStartRefund = (
	client: DomainClient,
): UseMutationResult<RefundDetail, Error, string> =>
	useDomainWrite(
		client,
		"toast",
		(id: string) => client.processRefund(id),
		isStaleRefundWrite,
	);

export const useCancelRefund = (
	client: DomainClient,
	id: string,
): UseMutationResult<RefundDetail, Error, void> =>
	useDomainWrite(
		client,
		"toast",
		() => client.cancelRefund(id),
		isStaleRefundWrite,
	);

export const useAttachRefundTransaction = (
	client: DomainClient,
	id: string,
	surface: MutationSurface,
): UseMutationResult<RefundDetail, Error, RefundAttachTransactionInput> =>
	useDomainWrite(
		client,
		surface,
		(input: RefundAttachTransactionInput) =>
			client.attachRefundTransaction(id, input),
		isStaleRefundWrite,
	);

export const useProviderCallbackList = (
	client: DomainClient,
	query: ProviderCallbackListQueryInput,
): UseQueryResult<ProviderCallbackList, Error> =>
	useQuery({
		queryKey: studioQueryKeys.domain.callbacks(client.id, query),
		queryFn: ({ signal }) => client.listProviderCallbacks(query, signal),
		placeholderData: keepPreviousData,
		staleTime: 5_000,
		retry: retryTransportOnly,
	});

export const useProviderCallback = (
	client: DomainClient,
	id: string,
): UseQueryResult<ProviderCallbackDetail, Error> =>
	useQuery({
		queryKey: studioQueryKeys.domain.callback(client.id, id),
		queryFn: ({ signal }) => client.getProviderCallback(id, signal),
		staleTime: 5_000,
		retry: retryTransportOnly,
	});

export const useCorrelationSearch = (
	client: DomainClient | null,
	term: string,
): UseQueryResult<CorrelationSearch, Error> =>
	useQuery({
		queryKey: studioQueryKeys.domain.correlation(client?.id ?? "", term),
		queryFn: ({ signal }) => {
			if (client === null) throw new Error("studio: no paired session");
			return client.searchCorrelation(term, signal);
		},
		enabled: client !== null && term !== "",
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

export const useWebhookEndpointSecret = (
	client: DomainClient,
	id: string,
	enabled: boolean,
): UseQueryResult<WebhookEndpointSecret, Error> =>
	useQuery({
		queryKey: studioQueryKeys.domain.webhookEndpointSecret(client.id, id),
		queryFn: ({ signal }) => client.revealWebhookEndpointSecret(id, signal),
		enabled,
		gcTime: 0,
		retry: retryTransportOnly,
	});

export const useEnableWebhookEndpoint = (
	client: DomainClient,
): UseMutationResult<WebhookEndpointFull, Error, string> =>
	useDomainWrite(client, "toast", (id: string) =>
		client.enableWebhookEndpoint(id),
	);

export type RotateWebhookEndpointSecretVariables = {
	id: string;
	input: WebhookEndpointRotateSecretInput;
};

export const useRotateWebhookEndpointSecret = (
	client: DomainClient,
): UseMutationResult<
	WebhookEndpointSecretRotation,
	Error,
	RotateWebhookEndpointSecretVariables
> =>
	useDomainWrite(
		client,
		"toast",
		({ id, input }: RotateWebhookEndpointSecretVariables) =>
			client.rotateWebhookEndpointSecret(id, input),
	);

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

export const useSendWebhookEndpointTest = (
	client: DomainClient,
): UseMutationResult<DeliverySummary, Error, string> =>
	useDomainWrite(client, "toast", (id: string) =>
		client.sendWebhookEndpointTest(id),
	);

export const useRetryDelivery = (
	client: DomainClient,
): UseMutationResult<DeliverySummary, Error, string> =>
	useDomainWrite(client, "toast", (id: string) =>
		client.retryWebhookDelivery(id),
	);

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
	surface: MutationSurface,
): UseMutationResult<ProductSummary, Error, ProductCreateInput> =>
	useDomainWrite(client, surface, (input: ProductCreateInput) =>
		client.createProduct(input),
	);

export const useUpdateProduct = (
	client: DomainClient,
	id: string,
	surface: MutationSurface,
): UseMutationResult<ProductSummary, Error, ProductUpdateInput> =>
	useDomainWrite(client, surface, (patch: ProductUpdateInput) =>
		client.updateProduct(id, patch),
	);

export const useArchiveProduct = (
	client: DomainClient,
	id: string,
): UseMutationResult<ProductSummary, Error, void> =>
	useDomainWrite(client, "toast", () => client.archiveProduct(id));

export const useUnarchiveProduct = (
	client: DomainClient,
	id: string,
): UseMutationResult<ProductSummary, Error, void> =>
	useDomainWrite(client, "caller", () => client.unarchiveProduct(id));

export const useDeleteProduct = (
	client: DomainClient,
): UseMutationResult<ProductDeleted, Error, string> =>
	useDomainWrite(client, "toast", (id: string) => client.deleteProduct(id));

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

export const useCreatePrice = (
	client: DomainClient,
	surface: MutationSurface,
): UseMutationResult<PriceCreateResult, Error, PriceCreateInputDraft> =>
	useDomainWrite(
		client,
		surface,
		(input: PriceCreateInputDraft) => client.createPrice(input),
		() => true,
	);

export const useUpdatePrice = (
	client: DomainClient,
	id: string,
	surface: MutationSurface,
): UseMutationResult<PriceSummary, Error, PriceUpdateInput> =>
	useDomainWrite(client, surface, (patch: PriceUpdateInput) =>
		client.updatePrice(id, patch),
	);

export const useArchivePrice = (
	client: DomainClient,
	id: string,
): UseMutationResult<PriceArchived, Error, void> =>
	useDomainWrite(client, "toast", () => client.archivePrice(id));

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
	surface: MutationSurface,
): UseMutationResult<DiscountSummary, Error, DiscountCreateInputDraft> =>
	useDomainWrite(client, surface, (input: DiscountCreateInputDraft) =>
		client.createDiscount(input),
	);

export const useUpdateDiscount = (
	client: DomainClient,
	id: string,
	surface: MutationSurface,
): UseMutationResult<DiscountSummary, Error, DiscountUpdateInput> =>
	useDomainWrite(client, surface, (patch: DiscountUpdateInput) =>
		client.updateDiscount(id, patch),
	);

export const useDeleteDiscount = (
	client: DomainClient,
): UseMutationResult<DiscountDeleted, Error, string> =>
	useDomainWrite(client, "toast", (id: string) => client.deleteDiscount(id));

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
	surface: MutationSurface,
): UseMutationResult<PaymentMethodDetail, Error, PaymentMethodCreateInput> =>
	useDomainWrite(
		client,
		surface,
		(input: PaymentMethodCreateInput) => client.createPaymentMethod(input),
		isStalePaymentMethodWrite,
	);

export const useUpdatePaymentMethod = (
	client: DomainClient,
	id: string,
	surface: MutationSurface,
): UseMutationResult<PaymentMethodDetail, Error, PaymentMethodUpdateInput> =>
	useDomainWrite(
		client,
		surface,
		(patch: PaymentMethodUpdateInput) => client.updatePaymentMethod(id, patch),
		isStalePaymentMethodWrite,
	);

export const useAttachPaymentMethod = (
	client: DomainClient,
	id: string,
	surface: MutationSurface,
): UseMutationResult<PaymentMethodDetail, Error, PaymentMethodAttachInput> =>
	useDomainWrite(
		client,
		surface,
		(input: PaymentMethodAttachInput) => client.attachPaymentMethod(id, input),
		isStalePaymentMethodWrite,
	);

export const useDetachPaymentMethod = (
	client: DomainClient,
	id: string,
): UseMutationResult<PaymentMethodDetail, Error, void> =>
	useDomainWrite(
		client,
		"toast",
		() => client.detachPaymentMethod(id),
		isStalePaymentMethodWrite,
	);

export const useDeletePaymentMethod = (
	client: DomainClient,
): UseMutationResult<PaymentMethodDeleted, Error, string> =>
	useDomainWrite(
		client,
		"toast",
		(id: string) => client.deletePaymentMethod(id),
		isStalePaymentMethodWrite,
	);

export const useMakeDefaultPaymentMethod = (
	client: DomainClient,
): UseMutationResult<PaymentMethodDetail, Error, string> =>
	useDomainWrite(
		client,
		"toast",
		(id: string) => client.makeDefaultPaymentMethod(id),
		isStalePaymentMethodWrite,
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
	enabled = true,
): UseQueryResult<BenefitDetail, Error> =>
	useQuery({
		queryKey: studioQueryKeys.domain.benefit(client.id, id),
		queryFn: ({ signal }) => client.getBenefit(id, signal),
		enabled,
		staleTime: 5_000,
		retry: retryTransportOnly,
	});

export const useGithubRepositories = (
	client: DomainClient,
): UseQueryResult<GithubRepositoryList, Error> =>
	useQuery({
		queryKey: studioQueryKeys.domain.githubRepositories(client.id),
		queryFn: ({ signal }) => client.listGithubRepositories(signal),
		staleTime: 60_000,
		refetchOnWindowFocus: false,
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
	surface: MutationSurface,
): UseMutationResult<BenefitDetail, Error, BenefitCreateInput> =>
	useDomainWrite(
		client,
		surface,
		(input: BenefitCreateInput) => client.createBenefit(input),
		isStaleBenefitWrite,
	);

export const useUpdateBenefit = (
	client: DomainClient,
	id: string,
	surface: MutationSurface,
): UseMutationResult<BenefitDetail, Error, BenefitUpdateInput> =>
	useDomainWrite(
		client,
		surface,
		(patch: BenefitUpdateInput) => client.updateBenefit(id, patch),
		isStaleBenefitWrite,
	);

export const useSetBenefitActive = (
	client: DomainClient,
	id: string,
): UseMutationResult<BenefitDetail, Error, boolean> =>
	useDomainWrite(
		client,
		"toast",
		(active: boolean) => client.updateBenefit(id, { active }),
		isStaleBenefitWrite,
	);

export const useDeleteBenefit = (
	client: DomainClient,
): UseMutationResult<BenefitDeleted, Error, string> =>
	useDomainWrite(
		client,
		"toast",
		(id: string) => client.deleteBenefit(id),
		isStaleBenefitWrite,
	);

export type BenefitProductLink = { benefitId: string; productId: string };

export const useAttachBenefitProduct = (
	client: DomainClient,
	surface: MutationSurface,
): UseMutationResult<BenefitDetail, Error, BenefitProductLink> =>
	useDomainWrite(
		client,
		surface,
		({ benefitId, productId }: BenefitProductLink) =>
			client.attachBenefitProduct(benefitId, { productId }),
		isStaleBenefitWrite,
	);

export const useDetachBenefitProduct = (
	client: DomainClient,
): UseMutationResult<BenefitDetail, Error, BenefitProductLink> =>
	useDomainWrite(
		client,
		"toast",
		({ benefitId, productId }: BenefitProductLink) =>
			client.detachBenefitProduct(benefitId, productId),
		isStaleBenefitWrite,
	);

export const useTestClockList = (
	client: DomainClient,
	query: TestClockListQueryInput,
): UseQueryResult<TestClockList, Error> =>
	useQuery({
		queryKey: studioQueryKeys.domain.testClocks(client.id, query),
		queryFn: ({ signal }) => client.listTestClocks(query, signal),
		placeholderData: keepPreviousData,
		refetchInterval: (current) =>
			current.state.data?.data.some((clock) => clock.status === "ADVANCING")
				? ADVANCE_POLL_MS
				: false,
		staleTime: 5_000,
		retry: retryTransportOnly,
	});

export const useTestClocksEnabled = (
	client: DomainClient,
	handshake: Handshake | undefined,
): boolean => {
	const query = { limit: 1 };
	const reported = handshake?.testClocks;
	const probe = useQuery({
		queryKey: studioQueryKeys.domain.testClocks(client.id, query),
		queryFn: ({ signal }) => client.listTestClocks(query, signal),
		enabled: handshake !== undefined && reported === undefined,
		staleTime: 60_000,
		retry: retryTransportOnly,
	});
	if (reported !== undefined) return reported;
	return probe.data !== undefined && probe.error === null;
};

const ADVANCE_POLL_MS = 1_000;

export const useTestClock = (
	client: DomainClient,
	id: string,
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
	surface: MutationSurface,
): UseMutationResult<TestClockSummary, Error, TestClockCreateInput> =>
	useDomainWrite(client, surface, (input: TestClockCreateInput) =>
		client.createTestClock(input),
	);

export const useAdvanceTestClock = (
	client: DomainClient,
	id: string,
	surface: MutationSurface,
): UseMutationResult<TestClockSummary, Error, TestClockAdvanceInput> =>
	useDomainWrite(
		client,
		surface,
		(input: TestClockAdvanceInput) => client.advanceTestClock(id, input),
		(error) =>
			error instanceof DomainLaneError && error.code === "test_clock_advancing",
	);

export const useDeleteTestClock = (
	client: DomainClient,
): UseMutationResult<TestClockDeleted, Error, string> =>
	useDomainWrite(client, "toast", (id: string) => client.deleteTestClock(id));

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

export const useDownloadInvoicePdf = (
	client: DomainClient,
	id: string,
): UseMutationResult<void, Error, void> => {
	const queryClient = useQueryClient();
	return useMutation({
		mutationFn: async () => {
			const pdf = await client.getInvoicePdf(id);
			download(pdf.blob, pdf.filename, "application/pdf");
		},
		meta: { surface: "toast" },
		onError: (error) => {
			if (!isStaleInvoiceWrite(error)) return;
			void queryClient.invalidateQueries({
				queryKey: studioQueryKeys.domain.invoice(client.id, id),
			});
		},
	});
};

export const useDownloadCreditNotePdf = (
	client: DomainClient,
	id: string,
): UseMutationResult<void, Error, void> =>
	useMutation({
		mutationFn: async () => {
			const pdf = await client.getCreditNotePdf(id);
			download(pdf.blob, pdf.filename, "application/pdf");
		},
		meta: { surface: "toast" },
	});

export const useCreateInvoice = (
	client: DomainClient,
	surface: MutationSurface,
): UseMutationResult<InvoiceSummary, Error, InvoiceCreateInputDraft> =>
	useDomainWrite(
		client,
		surface,
		(input: InvoiceCreateInputDraft) => client.createInvoice(input),
		isStaleInvoiceWrite,
	);

export const useUpdateInvoice = (
	client: DomainClient,
	id: string,
	surface: MutationSurface,
): UseMutationResult<InvoiceSummary, Error, InvoiceUpdateInput> =>
	useDomainWrite(
		client,
		surface,
		(patch: InvoiceUpdateInput) => client.updateInvoice(id, patch),
		isStaleInvoiceWrite,
	);

export const useFinalizeInvoice = (
	client: DomainClient,
	id: string,
): UseMutationResult<InvoiceSummary, Error, void> =>
	useDomainWrite(
		client,
		"toast",
		() => client.finalizeInvoice(id),
		isStaleInvoiceWrite,
	);

export const useVoidInvoice = (
	client: DomainClient,
	id: string,
): UseMutationResult<InvoiceSummary, Error, void> =>
	useDomainWrite(
		client,
		"toast",
		() => client.voidInvoice(id),
		isStaleInvoiceWrite,
	);

export const useMarkInvoiceUncollectible = (
	client: DomainClient,
	id: string,
): UseMutationResult<InvoiceSummary, Error, void> =>
	useDomainWrite(
		client,
		"toast",
		() => client.markInvoiceUncollectible(id),
		isStaleInvoiceWrite,
	);

export const useCreateInvoiceLine = (
	client: DomainClient,
	invoiceId: string,
	surface: MutationSurface,
): UseMutationResult<InvoiceLine, Error, InvoiceLineCreateInputDraft> =>
	useDomainWrite(
		client,
		surface,
		(input: InvoiceLineCreateInputDraft) =>
			client.createInvoiceLine(invoiceId, input),
		isStaleInvoiceWrite,
	);

type LinePatch = { lineId: string; patch: InvoiceLineUpdateInput };

export const useUpdateInvoiceLine = (
	client: DomainClient,
	invoiceId: string,
	surface: MutationSurface,
): UseMutationResult<InvoiceLine, Error, LinePatch> =>
	useDomainWrite(
		client,
		surface,
		({ lineId, patch }: LinePatch) =>
			client.updateInvoiceLine(invoiceId, lineId, patch),
		isStaleInvoiceWrite,
	);

export const useDeleteInvoiceLine = (
	client: DomainClient,
	invoiceId: string,
): UseMutationResult<InvoiceLineDeleted, Error, string> =>
	useDomainWrite(
		client,
		"toast",
		(lineId: string) => client.deleteInvoiceLine(invoiceId, lineId),
		isStaleInvoiceWrite,
	);

export const useCreditNoteList = (
	client: DomainClient,
	query: CreditNoteListQueryInput,
	enabled = true,
): UseQueryResult<CreditNoteList, Error> =>
	useQuery({
		queryKey: studioQueryKeys.domain.creditNotes(client.id, query),
		queryFn: ({ signal }) => client.listCreditNotes(query, signal),
		enabled,
		placeholderData: keepPreviousData,
		staleTime: 5_000,
		retry: retryTransportOnly,
	});

export const useCreditNote = (
	client: DomainClient,
	id: string,
): UseQueryResult<CreditNoteDetail, Error> =>
	useQuery({
		queryKey: studioQueryKeys.domain.creditNote(client.id, id),
		queryFn: ({ signal }) => client.getCreditNote(id, signal),
		staleTime: 5_000,
		retry: retryTransportOnly,
	});

export const useCreateCreditNote = (
	client: DomainClient,
	surface: MutationSurface,
): UseMutationResult<CreditNoteDetail, Error, CreditNoteCreateInput> =>
	useDomainWrite(
		client,
		surface,
		(input: CreditNoteCreateInput) => client.createCreditNote(input),
		isStaleCreditNoteWrite,
	);

export const useVoidCreditNote = (
	client: DomainClient,
	id: string,
): UseMutationResult<CreditNoteDetail, Error, void> =>
	useDomainWrite(
		client,
		"toast",
		() => client.voidCreditNote(id),
		isStaleCreditNoteWrite,
	);

const PAYOUT_POLL_MS = 3_000;

export const usePayoutList = (
	client: DomainClient,
	query: PayoutListQueryInput,
): UseQueryResult<PayoutList, Error> =>
	useQuery({
		queryKey: studioQueryKeys.domain.payouts(client.id, query),
		queryFn: ({ signal }) => client.listPayouts(query, signal),
		placeholderData: keepPreviousData,
		staleTime: 5_000,
		retry: retryTransportOnly,
		refetchInterval: (current) =>
			current.state.data?.data.some(
				(payout) =>
					payout.status === "PROCESSING" && !payout.needsReconciliation,
			)
				? PAYOUT_POLL_MS
				: false,
	});

export const usePayout = (
	client: DomainClient,
	id: string,
): UseQueryResult<PayoutDetail, Error> =>
	useQuery({
		queryKey: studioQueryKeys.domain.payout(client.id, id),
		queryFn: ({ signal }) => client.getPayout(id, signal),
		staleTime: 5_000,
		retry: retryTransportOnly,
		refetchInterval: (current) => {
			const payout = current.state.data?.payout;
			return payout?.status === "PROCESSING" && payout.notices.length === 0
				? PAYOUT_POLL_MS
				: false;
		},
	});

export const usePayoutBalance = (
	client: DomainClient,
	pollMs: number | false,
): UseQueryResult<AccountBalanceSnapshot, Error> =>
	useQuery({
		queryKey: studioQueryKeys.domain.payoutBalance(client.id),
		queryFn: ({ signal }) => client.getAccountBalance(signal),
		staleTime: 5_000,
		refetchInterval: pollMs,
		retry: retryTransportOnly,
	});

export const useRequestPayoutBalance = (
	client: DomainClient,
): UseMutationResult<AccountBalanceRequested, Error, void> =>
	useDomainWrite(client, "toast", () => client.requestAccountBalance());

export const useCreatePayout = (
	client: DomainClient,
	surface: MutationSurface,
): UseMutationResult<PayoutDetail, Error, PayoutCreateInput> =>
	useDomainWrite(
		client,
		surface,
		(input: PayoutCreateInput) => client.createPayout(input),
		isStalePayoutWrite,
	);

export const useX402PaymentList = (
	client: DomainClient,
	query: X402PaymentListQueryInput,
): UseQueryResult<X402PaymentList, Error> =>
	useQuery({
		queryKey: studioQueryKeys.domain.x402Payments(client.id, query),
		queryFn: ({ signal }) => client.listX402Payments(query, signal),
		placeholderData: keepPreviousData,
		staleTime: 5_000,
		retry: retryTransportOnly,
	});

export const useX402Payment = (
	client: DomainClient,
	id: string,
): UseQueryResult<X402PaymentDetail, Error> =>
	useQuery({
		queryKey: studioQueryKeys.domain.x402Payment(client.id, id),
		queryFn: ({ signal }) => client.getX402Payment(id, signal),
		staleTime: 5_000,
		retry: retryTransportOnly,
	});

export const useKeepX402Payment = (
	client: DomainClient,
	id: string,
	surface: MutationSurface,
): UseMutationResult<X402PaymentDetail, Error, X402PaymentKeepInput> =>
	useDomainWrite(
		client,
		surface,
		(input: X402PaymentKeepInput) => client.keepX402Payment(id, input),
		isStaleX402Keep,
	);

export const useX402Facilitator = (
	client: DomainClient,
): UseQueryResult<X402FacilitatorView, Error> =>
	useQuery({
		queryKey: studioQueryKeys.domain.x402Facilitator(client.id),
		queryFn: ({ signal }) => client.getX402Facilitator(signal),
		staleTime: 30_000,
		retry: retryTransportOnly,
	});

export const useProcessPayout = (
	client: DomainClient,
	id: string,
): UseMutationResult<PayoutDetail, Error, void> =>
	useDomainWrite(
		client,
		"toast",
		() => client.processPayout(id),
		isStalePayoutWrite,
	);

export const useCancelPayout = (
	client: DomainClient,
	id: string,
): UseMutationResult<PayoutDetail, Error, void> =>
	useDomainWrite(
		client,
		"toast",
		() => client.cancelPayout(id),
		isStalePayoutWrite,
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
	useDomainWrite(
		client,
		"toast",
		(input: SubscriptionCancelInput) => client.cancelSubscription(id, input),
		isStaleSubscriptionWrite,
	);

export const useKeepSubscription = (
	client: DomainClient,
	id: string,
): UseMutationResult<SubscriptionSummary, Error, void> =>
	useDomainWrite(
		client,
		"toast",
		() => client.keepSubscription(id),
		isStaleSubscriptionWrite,
	);

export const useSetSubscriptionBillingThreshold = (
	client: DomainClient,
	id: string,
): UseMutationResult<
	SubscriptionSummary,
	Error,
	SubscriptionBillingThresholdInput
> =>
	useDomainWrite(
		client,
		"toast",
		(input: SubscriptionBillingThresholdInput) =>
			client.setSubscriptionBillingThreshold(id, input),
		isStaleSubscriptionWrite,
	);

export const usePauseSubscription = (
	client: DomainClient,
	id: string,
): UseMutationResult<SubscriptionSummary, Error, SubscriptionPauseInput> =>
	useDomainWrite(
		client,
		"toast",
		(input: SubscriptionPauseInput) => client.pauseSubscription(id, input),
		isStaleSubscriptionWrite,
	);

export const useCancelSubscriptionChange = (
	client: DomainClient,
	id: string,
): UseMutationResult<
	SubscriptionSummary,
	Error,
	SubscriptionCancelChangeInput
> =>
	useDomainWrite(
		client,
		"toast",
		(input: SubscriptionCancelChangeInput) =>
			client.cancelSubscriptionChange(id, input),
		isStaleSubscriptionWrite,
	);

export const useResumeSubscription = (
	client: DomainClient,
	id: string,
): UseMutationResult<SubscriptionSummary, Error, SubscriptionResumeInput> =>
	useDomainWrite(
		client,
		"toast",
		(input: SubscriptionResumeInput) => client.resumeSubscription(id, input),
		isStaleSubscriptionWrite,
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

export const usePaymentLinkList = (
	client: DomainClient,
	query: PaymentLinkListQueryInput,
): UseQueryResult<PaymentLinkList, Error> =>
	useQuery({
		queryKey: studioQueryKeys.domain.paymentLinks(client.id, query),
		queryFn: ({ signal }) => client.listPaymentLinks(query, signal),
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
	surface: MutationSurface,
): UseMutationResult<
	CheckoutSessionSummary,
	Error,
	CheckoutSessionCreateInput
> =>
	useDomainWrite(
		client,
		surface,
		(input: CheckoutSessionCreateInput) => client.createCheckoutSession(input),
		isStaleCheckoutSessionWrite,
	);

export const useExpireCheckoutSession = (
	client: DomainClient,
	id: string,
): UseMutationResult<CheckoutSessionSummary, Error, void> =>
	useDomainWrite(
		client,
		"toast",
		() => client.expireCheckoutSession(id),
		isStaleCheckoutSessionWrite,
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
	enabled = true,
): UseQueryResult<UsageEventList, Error> =>
	useQuery({
		queryKey: studioQueryKeys.domain.usageEvents(client.id, query),
		queryFn: ({ signal }) => client.listUsageEvents(query, signal),
		enabled,
		placeholderData: keepPreviousData,
		staleTime: 5_000,
		retry: retryTransportOnly,
	});

export const useCreateMeter = (
	client: DomainClient,
	surface: MutationSurface,
): UseMutationResult<MeterSummary, Error, MeterCreateInput> =>
	useDomainWrite(client, surface, (input: MeterCreateInput) =>
		client.createMeter(input),
	);

export const useUpdateMeter = (
	client: DomainClient,
	id: string,
	surface: MutationSurface,
): UseMutationResult<MeterSummary, Error, MeterUpdateInput> =>
	useDomainWrite(client, surface, (input: MeterUpdateInput) =>
		client.updateMeter(id, input),
	);

export const useCreateUsageEvent = (
	client: DomainClient,
	surface: MutationSurface,
): UseMutationResult<UsageEventSummary, Error, UsageEventCreateInput> =>
	useDomainWrite(client, surface, (input: UsageEventCreateInput) =>
		client.createUsageEvent(input),
	);

export type StreamState = "connecting" | "open" | "reconnecting";

export const LOG_ROWS_MAX = 500;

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

const useSystemStream = (
	enabled: boolean,
	open: StreamOpen,
	onFrame: (frame: SseFrame) => void,
): { state: StreamState; retry: () => void } => {
	const [state, setState] = useState<StreamState>("connecting");
	const [nonce, setNonce] = useState(0);

	useEffect(() => {
		if (!enabled) {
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

	const resume = useRef<{ scope: typeof scope; id: string } | null>(null);

	const onFrame = useCallback(
		(frame: SseFrame): void => {
			if (frame.event !== "log") return;
			if (typeof frame.data !== "object" || frame.data === null) return;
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

export const useEventTail = (
	query: EventStreamQueryInput,
	enabled: boolean,
): { state: StreamState; events: RuntimeEventFrame[]; clear: () => void } => {
	const { session } = useSession();
	const encodedQuery = encodeEventStreamQuery(query);
	const clientId = session?.client.id;
	const baseUrl = session?.client.baseUrl;
	const token = session?.pairing.token;
	const scope = useMemo(
		() => ({ clientId, baseUrl, token, query: encodedQuery }),
		[clientId, baseUrl, token, encodedQuery],
	);
	const [buffer, setBuffer] = useState<{
		scope: typeof scope;
		events: RuntimeEventFrame[];
	}>(() => ({ scope, events: [] }));
	if (buffer.scope !== scope) setBuffer({ scope, events: [] });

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
