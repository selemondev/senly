/**
 * The connector's domain lane: the Senly-object surface (overview counters and
 * the customer explorer) over a booted instance's `$context`.
 *
 * Unlike the database lane, nothing here touches SQL: every read goes through
 * the instance's own adapters, which is what keeps studio's answers identical
 * to the public API's. And unlike a lane that owns a driver, this one owns no
 * resource at all — an app whose context never boots must degrade to a
 * `domain_unavailable` response here, never take the connector down with it.
 *
 * The routes are exported as a table rather than wired into the connector from
 * the inside: `domainRoutes(lane)` hands the connector three entries that
 * already own their own error translation, so mounting the lane is a five-line
 * hookup and this module stays free of `node:http`.
 */
import {
	customerListQuerySchema,
	decodeCustomerListQuery,
	DOMAIN_LANE_BASE,
} from "./contract";
import type {
	CustomerDetail,
	CustomerList,
	CustomerListQueryInput,
	DomainOverview,
} from "./contract";
import {
	DOMAIN_ERROR_STATUS,
	StudioDomainError,
	toDomainError,
} from "./errors";
import { readCounters, readCustomerDetail, readCustomers } from "./read";
import type { DomainContext } from "./read";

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

export type DomainLane = {
	/** Counters read fresh: the overview is a live dashboard, not a snapshot. */
	overview(): Promise<DomainOverview>;
	/**
	 * Validates and defaults its own query, so callers hand over what they
	 * have: a bad cursor rejects with `invalid_query` rather than reaching a
	 * uuid comparison.
	 */
	listCustomers(query: CustomerListQueryInput): Promise<CustomerList>;
	/** Rejects with `unknown_customer` when the id resolves to nothing. */
	getCustomer(customerId: string): Promise<CustomerDetail>;
};

/** What a {@link DomainRoute} answers: a status and the body to serialize. */
export type DomainRouteResult = { status: number; body: unknown };

/** One entry of the table the connector mounts. */
export type DomainRoute = {
	method: "GET";
	/**
	 * The pathname this route answers. A `:id` segment is a placeholder, not a
	 * literal — {@link matchDomainRoute} is what resolves it.
	 */
	path: string;
	/** Answers every failure itself: this never rejects. */
	handle(url: URL): Promise<DomainRouteResult>;
};

export const createDomainLane = (input: {
	/**
	 * The booted instance's `$context`. Passed as a promise because studio
	 * resolves the instance module before its context settles, and because a
	 * context that never boots must degrade to a lane error.
	 */
	ctxPromise: Promise<DomainContext>;
	/** The lane's clock, for the overview's 24h window. Defaults to `Date`. */
	now?: (() => Date) | undefined;
}): DomainLane => {
	// Fold the rejection into a value the moment the lane is built: an app that
	// cannot boot its context would otherwise leave an unhandled rejection
	// behind and kill the connector process before any request arrives.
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

	return {
		overview: async () => {
			const at = now();
			return {
				counters: await run((ctx) => readCounters(ctx, at)),
				generatedAt: at.toISOString(),
			};
		},
		listCustomers: (query) => {
			// The route parses the query string, but the lane is exported on its
			// own: a malformed cursor must be named here too, or it reaches a
			// uuid comparison and reports itself as the instance being down.
			const parsed = customerListQuerySchema.safeParse(query);
			if (!parsed.success) {
				const issue = parsed.error.issues[0];
				return Promise.reject(
					new StudioDomainError(
						"invalid_query",
						issue === undefined
							? "the customer query could not be parsed."
							: `${issue.path.join(".") || "query"}: ${issue.message}`,
					),
				);
			}
			return run((ctx) => readCustomers(ctx, parsed.data));
		},
		getCustomer: (customerId) =>
			run((ctx) => readCustomerDetail(ctx, customerId)),
	};
};

/** The id placeholder in {@link domainRoutes}' customer detail path. */
const ID_SEGMENT = ":id";

const CUSTOMERS_PATH = `${DOMAIN_LANE_BASE}/customers`;
const CUSTOMER_DETAIL_PATH = `${CUSTOMERS_PATH}/${ID_SEGMENT}`;

/** Translate a lane rejection into the status and body the route answers. */
const failure = (cause: unknown): DomainRouteResult => {
	const domainError = toDomainError(cause);
	return {
		status: DOMAIN_ERROR_STATUS[domainError.code],
		body: { code: domainError.code, message: domainError.message },
	};
};

const answer = async (
	read: () => Promise<unknown>,
): Promise<DomainRouteResult> => {
	try {
		return { status: 200, body: await read() };
	} catch (error) {
		return failure(error);
	}
};

/**
 * The routes the connector mounts for this lane. Each entry owns its own query
 * parsing and error translation, so the connector only has to match a path,
 * await `handle`, and serialize `body` at `status`.
 */
export const domainRoutes = (lane: DomainLane): DomainRoute[] => [
	{
		method: "GET",
		path: `${DOMAIN_LANE_BASE}/overview`,
		handle: () => answer(() => lane.overview()),
	},
	{
		method: "GET",
		path: CUSTOMERS_PATH,
		handle: (url) => {
			const parsed = decodeCustomerListQuery(url.searchParams);
			if (!parsed.success) {
				const issue = parsed.error.issues[0];
				return Promise.resolve(
					failure(
						new StudioDomainError(
							"invalid_query",
							issue === undefined
								? "the customer query could not be parsed."
								: `${issue.path.join(".") || "query"}: ${issue.message}`,
						),
					),
				);
			}
			return answer(() => lane.listCustomers(parsed.data));
		},
	},
	{
		method: "GET",
		path: CUSTOMER_DETAIL_PATH,
		handle: (url) => {
			const id = customerIdFrom(url.pathname);
			if (id === null) {
				return Promise.resolve(
					failure(
						new StudioDomainError(
							"invalid_query",
							"a customer id is required in the path.",
						),
					),
				);
			}
			return answer(() => lane.getCustomer(id));
		},
	},
];

/** The `<id>` of `/api/studio/domain/customers/<id>`, or null if absent. */
const customerIdFrom = (pathname: string): string | null => {
	if (!pathname.startsWith(`${CUSTOMERS_PATH}/`)) return null;
	const rest = pathname.slice(CUSTOMERS_PATH.length + 1);
	// One segment only: a nested path is a different (unmounted) route, not a
	// customer id with a slash in it.
	if (rest === "" || rest.includes("/")) return null;
	return decodeURIComponent(rest);
};

/**
 * Resolve a request pathname against a route table, honouring the `:id`
 * placeholder. The connector calls this instead of comparing paths itself, so
 * the lane owns the shape of its own urls.
 */
export const matchDomainRoute = (
	routes: DomainRoute[],
	url: URL,
): DomainRoute | null => {
	for (const route of routes) {
		if (route.path === url.pathname) return route;
		if (
			route.path === CUSTOMER_DETAIL_PATH &&
			customerIdFrom(url.pathname) !== null
		) {
			return route;
		}
	}
	return null;
};
