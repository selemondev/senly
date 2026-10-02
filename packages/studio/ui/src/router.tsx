import { createRoute, createRouter, redirect } from "@tanstack/react-router";

import { rootRoute } from "./router-root";
import { CheckoutSessionDetailPage } from "./routes/checkout-sessions/detail";
import { CheckoutSessionsListPage } from "./routes/checkout-sessions/list";
import { checkoutSessionsSearchSchema } from "./routes/checkout-sessions/search";
import { CustomerDetailPage } from "./routes/customers/detail";
import { CustomersListPage } from "./routes/customers/list";
import { customersSearchSchema } from "./routes/customers/search";
import { SqlConsolePage } from "./routes/database/console/index";
import { consoleSearchSchema } from "./routes/database/console/search";
import { DatabaseIndexPage } from "./routes/database/index";
import { DatabaseLayout } from "./routes/database/layout";
import { tableSearchSchema } from "./routes/database/search";
import { DatabaseTablePage } from "./routes/database/table";
import { DiscountDetailPage } from "./routes/discounts/detail";
import { DiscountsListPage } from "./routes/discounts/list";
import { discountsSearchSchema } from "./routes/discounts/search";
import { EventDetailPage } from "./routes/events/detail";
import { EventsListPage } from "./routes/events/list";
import { eventsSearchSchema } from "./routes/events/search";
import { InvoiceDetailPage } from "./routes/invoices/detail";
import { InvoicesListPage } from "./routes/invoices/list";
import { invoicesSearchSchema } from "./routes/invoices/search";
import { LogsPage } from "./routes/logs/index";
import { logsSearchSchema } from "./routes/logs/view";
import { MeterDetailPage } from "./routes/meters/detail";
import { MetersListPage } from "./routes/meters/list";
import { metersSearchSchema } from "./routes/meters/search";
import { PaymentIntentDetailPage } from "./routes/payment-intents/detail";
import { PaymentIntentsListPage } from "./routes/payment-intents/list";
import { paymentIntentsSearchSchema } from "./routes/payment-intents/search";
import { PriceDetailPage } from "./routes/prices/detail";
import { PricesListPage } from "./routes/prices/list";
import { pricesSearchSchema } from "./routes/prices/search";
import { ProductDetailPage } from "./routes/products/detail";
import { ProductsListPage } from "./routes/products/list";
import { productsSearchSchema } from "./routes/products/search";
import { SubscriptionDetailPage } from "./routes/subscriptions/detail";
import { SubscriptionsListPage } from "./routes/subscriptions/list";
import { subscriptionsSearchSchema } from "./routes/subscriptions/search";
import { TransactionDetailPage } from "./routes/transactions/detail";
import { TransactionsListPage } from "./routes/transactions/list";
import { transactionsSearchSchema } from "./routes/transactions/search";
import { UsageEventsListPage } from "./routes/usage-events/list";
import { usageEventsSearchSchema } from "./routes/usage-events/search";
import { WebhookDeliveryDetailPage } from "./routes/webhook-deliveries/detail";
import { WebhookEndpointDetailPage } from "./routes/webhooks/detail";
import { WebhooksListPage } from "./routes/webhooks/list";
import {
	endpointDeliveriesSearchSchema,
	webhooksSearchSchema,
} from "./routes/webhooks/search";
import { NotFoundPage } from "./shell/not-found";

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

const productsRoute = createRoute({
	getParentRoute: () => rootRoute,
	path: "/products",
});

const productsListRoute = createRoute({
	getParentRoute: () => productsRoute,
	path: "/",
	validateSearch: (input: Record<string, unknown>) =>
		productsSearchSchema.parse(input),
	component: ProductsListPage,
});

const productDetailRoute = createRoute({
	getParentRoute: () => productsRoute,
	path: "$id",
	component: ProductDetailPage,
});

const pricesRoute = createRoute({
	getParentRoute: () => rootRoute,
	path: "/prices",
});

const pricesListRoute = createRoute({
	getParentRoute: () => pricesRoute,
	path: "/",
	validateSearch: (input: Record<string, unknown>) =>
		pricesSearchSchema.parse(input),
	component: PricesListPage,
});

const priceDetailRoute = createRoute({
	getParentRoute: () => pricesRoute,
	path: "$id",
	component: PriceDetailPage,
});

const discountsRoute = createRoute({
	getParentRoute: () => rootRoute,
	path: "/discounts",
});

const discountsListRoute = createRoute({
	getParentRoute: () => discountsRoute,
	path: "/",
	validateSearch: (input: Record<string, unknown>) =>
		discountsSearchSchema.parse(input),
	component: DiscountsListPage,
});

const discountDetailRoute = createRoute({
	getParentRoute: () => discountsRoute,
	path: "$id",
	component: DiscountDetailPage,
});

const invoicesRoute = createRoute({
	getParentRoute: () => rootRoute,
	path: "/invoices",
});

const invoicesListRoute = createRoute({
	getParentRoute: () => invoicesRoute,
	path: "/",
	validateSearch: (input: Record<string, unknown>) =>
		invoicesSearchSchema.parse(input),
	component: InvoicesListPage,
});

const invoiceDetailRoute = createRoute({
	getParentRoute: () => invoicesRoute,
	path: "$id",
	component: InvoiceDetailPage,
});

const subscriptionsRoute = createRoute({
	getParentRoute: () => rootRoute,
	path: "/subscriptions",
});

const subscriptionsListRoute = createRoute({
	getParentRoute: () => subscriptionsRoute,
	path: "/",
	validateSearch: (input: Record<string, unknown>) =>
		subscriptionsSearchSchema.parse(input),
	component: SubscriptionsListPage,
});

const subscriptionDetailRoute = createRoute({
	getParentRoute: () => subscriptionsRoute,
	path: "$id",
	component: SubscriptionDetailPage,
});

const checkoutSessionsRoute = createRoute({
	getParentRoute: () => rootRoute,
	path: "/checkout-sessions",
});

const checkoutSessionsListRoute = createRoute({
	getParentRoute: () => checkoutSessionsRoute,
	path: "/",
	validateSearch: (input: Record<string, unknown>) =>
		checkoutSessionsSearchSchema.parse(input),
	component: CheckoutSessionsListPage,
});

const checkoutSessionDetailRoute = createRoute({
	getParentRoute: () => checkoutSessionsRoute,
	path: "$id",
	component: CheckoutSessionDetailPage,
});

const metersRoute = createRoute({
	getParentRoute: () => rootRoute,
	path: "/meters",
});

const metersListRoute = createRoute({
	getParentRoute: () => metersRoute,
	path: "/",
	validateSearch: (input: Record<string, unknown>) =>
		metersSearchSchema.parse(input),
	component: MetersListPage,
});

const meterDetailRoute = createRoute({
	getParentRoute: () => metersRoute,
	path: "$id",
	component: MeterDetailPage,
});

const usageEventsRoute = createRoute({
	getParentRoute: () => rootRoute,
	path: "/usage-events",
	validateSearch: (input: Record<string, unknown>) =>
		usageEventsSearchSchema.parse(input),
	component: UsageEventsListPage,
});

const paymentIntentsRoute = createRoute({
	getParentRoute: () => rootRoute,
	path: "/payment-intents",
});

const paymentIntentsListRoute = createRoute({
	getParentRoute: () => paymentIntentsRoute,
	path: "/",
	// Every field self-heals, so a hand-edited URL degrades to the newest
	// page instead of throwing into an error boundary.
	validateSearch: (input: Record<string, unknown>) =>
		paymentIntentsSearchSchema.parse(input),
	component: PaymentIntentsListPage,
});

const paymentIntentDetailRoute = createRoute({
	getParentRoute: () => paymentIntentsRoute,
	path: "$id",
	component: PaymentIntentDetailPage,
});

const transactionsRoute = createRoute({
	getParentRoute: () => rootRoute,
	path: "/transactions",
});

const transactionsListRoute = createRoute({
	getParentRoute: () => transactionsRoute,
	path: "/",
	validateSearch: (input: Record<string, unknown>) =>
		transactionsSearchSchema.parse(input),
	component: TransactionsListPage,
});

const transactionDetailRoute = createRoute({
	getParentRoute: () => transactionsRoute,
	path: "$id",
	component: TransactionDetailPage,
});

const eventsRoute = createRoute({
	getParentRoute: () => rootRoute,
	path: "/events",
});

const eventsListRoute = createRoute({
	getParentRoute: () => eventsRoute,
	path: "/",
	validateSearch: (input: Record<string, unknown>) =>
		eventsSearchSchema.parse(input),
	component: EventsListPage,
});

const eventDetailRoute = createRoute({
	getParentRoute: () => eventsRoute,
	path: "$id",
	component: EventDetailPage,
});

const webhooksRoute = createRoute({
	getParentRoute: () => rootRoute,
	path: "/webhooks",
});

const webhooksListRoute = createRoute({
	getParentRoute: () => webhooksRoute,
	path: "/",
	validateSearch: (input: Record<string, unknown>) =>
		webhooksSearchSchema.parse(input),
	component: WebhooksListPage,
});

// The endpoint detail pages its deliveries through the URL, so its own
// search self-heals to the first page like every list route.
const webhookDetailRoute = createRoute({
	getParentRoute: () => webhooksRoute,
	path: "$id",
	validateSearch: (input: Record<string, unknown>) =>
		endpointDeliveriesSearchSchema.parse(input),
	component: WebhookEndpointDetailPage,
});

// A delivery is reached from an endpoint or an event, never listed on its
// own, so this resource is a lone detail route.
const webhookDeliveriesRoute = createRoute({
	getParentRoute: () => rootRoute,
	path: "/webhook-deliveries",
});

const webhookDeliveryDetailRoute = createRoute({
	getParentRoute: () => webhookDeliveriesRoute,
	path: "$id",
	component: WebhookDeliveryDetailPage,
});

const logsRoute = createRoute({
	getParentRoute: () => rootRoute,
	path: "/logs",
	validateSearch: (input: Record<string, unknown>) =>
		logsSearchSchema.parse(input),
	component: LogsPage,
});

// Code-based routes, not file-based: the route set is small, every page is
// eagerly loaded for instant navigation, and the tree stays greppable.
const routeTree = rootRoute.addChildren([
	indexRoute,
	customersRoute.addChildren([customersListRoute, customerDetailRoute]),
	productsRoute.addChildren([productsListRoute, productDetailRoute]),
	pricesRoute.addChildren([pricesListRoute, priceDetailRoute]),
	discountsRoute.addChildren([discountsListRoute, discountDetailRoute]),
	invoicesRoute.addChildren([invoicesListRoute, invoiceDetailRoute]),
	subscriptionsRoute.addChildren([
		subscriptionsListRoute,
		subscriptionDetailRoute,
	]),
	checkoutSessionsRoute.addChildren([
		checkoutSessionsListRoute,
		checkoutSessionDetailRoute,
	]),
	metersRoute.addChildren([metersListRoute, meterDetailRoute]),
	usageEventsRoute,
	paymentIntentsRoute.addChildren([
		paymentIntentsListRoute,
		paymentIntentDetailRoute,
	]),
	transactionsRoute.addChildren([
		transactionsListRoute,
		transactionDetailRoute,
	]),
	eventsRoute.addChildren([eventsListRoute, eventDetailRoute]),
	webhooksRoute.addChildren([webhooksListRoute, webhookDetailRoute]),
	webhookDeliveriesRoute.addChildren([webhookDeliveryDetailRoute]),
	logsRoute,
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
		defaultNotFoundComponent: NotFoundPage,
	});

declare module "@tanstack/react-router" {
	interface Register {
		router: ReturnType<typeof createStudioRouter>;
	}

	interface HistoryState {
		from?: "list";
	}
}
