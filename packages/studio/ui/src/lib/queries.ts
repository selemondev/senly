import {
	keepPreviousData,
	useMutation,
	useQuery,
	useQueryClient,
} from "@tanstack/react-query";
import type { UseMutationResult, UseQueryResult } from "@tanstack/react-query";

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
	CustomerCreateInput,
	CustomerDeleted,
	CustomerDetail,
	CustomerList,
	CustomerListQueryInput,
	CustomerSummary,
	CustomerUpdateInput,
	DomainOverview,
} from "../../../src/lanes/domain/contract";
import type { ConnectorClient, Handshake } from "./connector";
import { ConnectorError } from "./connector";
import { DatabaseLaneError } from "./database-client";
import type { DatabaseClient } from "./database-client";
import { DomainLaneError } from "./domain-client";
import type { DomainClient } from "./domain-client";

/**
 * Invalidation roots live beside the leaf keys so a mutation can drop every
 * variant of a resource at once; later phases add their resources here.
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
 * Every write drops the whole lane root rather than a leaf key.
 *
 * A created customer moves the overview's counter and belongs on the first
 * page of the list; a renamed one changes the row behind whichever page the
 * reader came from as well as their own detail entry; a deleted one leaves a
 * hole in pages the reader can step back to. The root drops all of it in one
 * call, which is what its doc comment above promises, and the only cost is an
 * aggregate read the dashboard already polls for.
 *
 * Nothing is written through into the cache. A write answers with a
 * `CustomerSummary`, while the detail entry holds a `CustomerDetail` — the
 * summary plus `metadata` and three related lists. Merging one into the other
 * would have to invent the parts the response does not carry, and `metadata`
 * is a field an update can change, so the merge would show a stale value.
 *
 * Failures are not handled here: the client throws `DomainLaneError`, and
 * `app.tsx`'s `MutationCache` turns it into the one toast every write shares.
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
