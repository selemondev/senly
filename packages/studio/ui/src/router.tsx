import {
	createRootRoute,
	createRoute,
	createRouter,
	redirect,
} from "@tanstack/react-router";

import { NuqsAdapter } from "./lib/nuqs-adapter";
import { CustomerDetailPage } from "./routes/customers/detail";
import { CustomersListPage } from "./routes/customers/list";
import { customersSearchSchema } from "./routes/customers/search";
import { SqlConsolePage } from "./routes/database/console/index";
import { consoleSearchSchema } from "./routes/database/console/search";
import { DatabaseIndexPage } from "./routes/database/index";
import { DatabaseLayout } from "./routes/database/layout";
import { tableSearchSchema } from "./routes/database/search";
import { DatabaseTablePage } from "./routes/database/table";
import { RootLayout } from "./shell/root-layout";

/**
 * `nuqs` owns the search params a single control types or toggles — it does
 * the throttling, the replace-vs-push choice and the clear-on-default that
 * every one of those controls used to hand-roll. Route-level validation stays
 * with TanStack Router, which is still the source of truth for what a URL
 * means; the adapter just lets a control write one key without rebuilding the
 * whole search object.
 */
const rootRoute = createRootRoute({
	component: () => (
		<NuqsAdapter>
			<RootLayout />
		</NuqsAdapter>
	),
});

// There is no dashboard: the first resource in the nav is the landing
// surface, so the root path forwards to it rather than holding a page of
// its own.
const indexRoute = createRoute({
	getParentRoute: () => rootRoute,
	path: "/",
	beforeLoad: () => {
		// The list's search params are required by the route's type; the
		// schema's own defaults are the newest-first first page.
		throw redirect({
			to: "/customers",
			search: customersSearchSchema.parse({}),
		});
	},
});

const databaseRoute = createRoute({
	getParentRoute: () => rootRoute,
	path: "/database",
	component: DatabaseLayout,
});

const databaseIndexRoute = createRoute({
	getParentRoute: () => databaseRoute,
	path: "/",
	component: DatabaseIndexPage,
});

const databaseConsoleRoute = createRoute({
	getParentRoute: () => databaseRoute,
	path: "console",
	// `?sql=` self-heals, so a truncated shared link opens the console on
	// the local draft instead of an error boundary.
	validateSearch: (input: Record<string, unknown>) =>
		consoleSearchSchema.parse(input),
	component: SqlConsolePage,
});

const databaseTableRoute = createRoute({
	getParentRoute: () => databaseRoute,
	path: "$table",
	// Every field self-heals, so a hand-edited URL degrades to a sane view
	// instead of throwing into an error boundary.
	validateSearch: (input: Record<string, unknown>) =>
		tableSearchSchema.parse(input),
	component: DatabaseTablePage,
});

const customersRoute = createRoute({
	getParentRoute: () => rootRoute,
	path: "/customers",
});

const customersListRoute = createRoute({
	getParentRoute: () => customersRoute,
	path: "/",
	// Every field self-heals, so a hand-edited URL degrades to the newest
	// page instead of throwing into an error boundary.
	validateSearch: (input: Record<string, unknown>) =>
		customersSearchSchema.parse(input),
	component: CustomersListPage,
});

const customerDetailRoute = createRoute({
	getParentRoute: () => customersRoute,
	path: "$id",
	component: CustomerDetailPage,
});

// Code-based routes, not file-based: the route set is small, every page is
// eagerly loaded for instant navigation, and the tree stays greppable.
const routeTree = rootRoute.addChildren([
	indexRoute,
	customersRoute.addChildren([customersListRoute, customerDetailRoute]),
	databaseRoute.addChildren([
		databaseIndexRoute,
		databaseConsoleRoute,
		databaseTableRoute,
	]),
]);

/**
 * Repeatable params, not JSON blobs. The router's default serialization puts
 * arrays through `JSON.stringify` into a single param, which would make the
 * explorer's `?filter=…&filter=…` unreadable and — worse — different from
 * the query string the connector's rows route parses. Keeping both sides on
 * plain repeated params means a URL from the address bar and a URL from
 * `encodeRowsQuery` are the same string.
 *
 * Values stay strings on the way in; each route's `validateSearch` coerces.
 */
const parseStudioSearch = (searchStr: string): Record<string, unknown> => {
	const params = new URLSearchParams(
		searchStr.startsWith("?") ? searchStr.slice(1) : searchStr,
	);
	const search: Record<string, unknown> = {};
	for (const key of params.keys()) {
		if (key in search) continue;
		const values = params.getAll(key);
		search[key] = values.length > 1 ? values : values[0];
	}
	return search;
};

const stringifyStudioSearch = (search: Record<string, unknown>): string => {
	const params = new URLSearchParams();
	for (const [key, value] of Object.entries(search)) {
		if (value === undefined || value === null) continue;
		if (Array.isArray(value)) {
			for (const item of value) params.append(key, String(item));
			continue;
		}
		params.set(key, String(value));
	}
	const encoded = params.toString();
	return encoded === "" ? "" : `?${encoded}`;
};

export const createStudioRouter = () =>
	createRouter({
		routeTree,
		parseSearch: parseStudioSearch,
		stringifySearch: stringifyStudioSearch,
	});

declare module "@tanstack/react-router" {
	interface Register {
		router: ReturnType<typeof createStudioRouter>;
	}
}
