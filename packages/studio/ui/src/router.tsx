import {
	createHashHistory,
	createRoute,
	createRouter,
	redirect,
} from "@tanstack/react-router";

import { rootRoute } from "./router-root";
import { BenefitGrantDetailPage } from "./routes/benefit-grants/detail";
import { BenefitGrantsListPage } from "./routes/benefit-grants/list";
import { benefitGrantsSearchSchema } from "./routes/benefit-grants/search";
import { BenefitDetailPage } from "./routes/benefits/detail";
import { BenefitsListPage } from "./routes/benefits/list";
import { benefitsSearchSchema } from "./routes/benefits/search";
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
import { JobDetailPage } from "./routes/jobs/detail";
import { JobErrorsPage } from "./routes/jobs/errors";
import { JobsLayout } from "./routes/jobs/layout";
import { JobMetricsPage } from "./routes/jobs/metrics";
import { JobsOverviewPage } from "./routes/jobs/overview";
import { JobRunsPage } from "./routes/jobs/runs";
import { JobSchedulersPage } from "./routes/jobs/schedulers";
import {
	jobDetailSearchSchema,
	jobRunsSearchSchema,
	jobSchedulersSearchSchema,
} from "./routes/jobs/search";
import { LogsPage } from "./routes/logs/index";
import { logsSearchSchema } from "./routes/logs/view";
import { MeterDetailPage } from "./routes/meters/detail";
import { MetersListPage } from "./routes/meters/list";
import { metersSearchSchema } from "./routes/meters/search";
import { PaymentIntentDetailPage } from "./routes/payment-intents/detail";
import { PaymentIntentsListPage } from "./routes/payment-intents/list";
import { paymentIntentsSearchSchema } from "./routes/payment-intents/search";
import { PaymentMethodDetailPage } from "./routes/payment-methods/detail";
import { PaymentMethodsListPage } from "./routes/payment-methods/list";
import { paymentMethodsSearchSchema } from "./routes/payment-methods/search";
import { PriceDetailPage } from "./routes/prices/detail";
import { PricesListPage } from "./routes/prices/list";
import { pricesSearchSchema } from "./routes/prices/search";
import { ProductDetailPage } from "./routes/products/detail";
import { ProductsListPage } from "./routes/products/list";
import { productsSearchSchema } from "./routes/products/search";
import { ReceiptDetailPage } from "./routes/receipts/detail";
import { ReceiptsListPage } from "./routes/receipts/list";
import { receiptsSearchSchema } from "./routes/receipts/search";
import { SubscriptionDetailPage } from "./routes/subscriptions/detail";
import { SubscriptionsListPage } from "./routes/subscriptions/list";
import { subscriptionsSearchSchema } from "./routes/subscriptions/search";
import { TestClockDetailPage } from "./routes/test-clocks/detail";
import { TestClocksListPage } from "./routes/test-clocks/list";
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

// There is no dashboard, so the root forwards to the first resource in the nav.
const indexRoute = createRoute({
	getParentRoute: () => rootRoute,
	path: "/",
	beforeLoad: () => {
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
	// `?sql=` self-heals, so a truncated shared link opens the local draft instead of an error.
	validateSearch: (input: Record<string, unknown>) =>
		consoleSearchSchema.parse(input),
	component: SqlConsolePage,
});

const databaseTableRoute = createRoute({
	getParentRoute: () => databaseRoute,
	path: "$table",
	// Every field self-heals, so a hand-edited URL never throws into an error boundary.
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
	// Every field self-heals, so a hand-edited URL never throws into an error boundary.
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

const benefitsRoute = createRoute({
	getParentRoute: () => rootRoute,
	path: "/benefits",
});

const benefitsListRoute = createRoute({
	getParentRoute: () => benefitsRoute,
	path: "/",
	validateSearch: (input: Record<string, unknown>) =>
		benefitsSearchSchema.parse(input),
	component: BenefitsListPage,
});

const benefitDetailRoute = createRoute({
	getParentRoute: () => benefitsRoute,
	path: "$id",
	component: BenefitDetailPage,
});

const benefitGrantsRoute = createRoute({
	getParentRoute: () => rootRoute,
	path: "/benefit-grants",
});

const benefitGrantsListRoute = createRoute({
	getParentRoute: () => benefitGrantsRoute,
	path: "/",
	validateSearch: (input: Record<string, unknown>) =>
		benefitGrantsSearchSchema.parse(input),
	component: BenefitGrantsListPage,
});

const benefitGrantDetailRoute = createRoute({
	getParentRoute: () => benefitGrantsRoute,
	path: "$id",
	component: BenefitGrantDetailPage,
});

const paymentIntentsRoute = createRoute({
	getParentRoute: () => rootRoute,
	path: "/payment-intents",
});

const paymentIntentsListRoute = createRoute({
	getParentRoute: () => paymentIntentsRoute,
	path: "/",
	// Every field self-heals, so a hand-edited URL never throws into an error boundary.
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

const receiptsRoute = createRoute({
	getParentRoute: () => rootRoute,
	path: "/receipts",
});

const receiptsListRoute = createRoute({
	getParentRoute: () => receiptsRoute,
	path: "/",
	validateSearch: (input: Record<string, unknown>) =>
		receiptsSearchSchema.parse(input),
	component: ReceiptsListPage,
});

const receiptDetailRoute = createRoute({
	getParentRoute: () => receiptsRoute,
	path: "$id",
	component: ReceiptDetailPage,
});

const paymentMethodsRoute = createRoute({
	getParentRoute: () => rootRoute,
	path: "/payment-methods",
});

const paymentMethodsListRoute = createRoute({
	getParentRoute: () => paymentMethodsRoute,
	path: "/",
	validateSearch: (input: Record<string, unknown>) =>
		paymentMethodsSearchSchema.parse(input),
	component: PaymentMethodsListPage,
});

const paymentMethodDetailRoute = createRoute({
	getParentRoute: () => paymentMethodsRoute,
	path: "$id",
	component: PaymentMethodDetailPage,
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

// Deliveries page through the URL, so this search self-heals like every list route.
const webhookDetailRoute = createRoute({
	getParentRoute: () => webhooksRoute,
	path: "$id",
	validateSearch: (input: Record<string, unknown>) =>
		endpointDeliveriesSearchSchema.parse(input),
	component: WebhookEndpointDetailPage,
});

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

const testClocksRoute = createRoute({
	getParentRoute: () => rootRoute,
	path: "/test-clocks",
});

const testClocksListRoute = createRoute({
	getParentRoute: () => testClocksRoute,
	path: "/",
	component: TestClocksListPage,
});

const testClockDetailRoute = createRoute({
	getParentRoute: () => testClocksRoute,
	path: "$id",
	component: TestClockDetailPage,
});

const jobsRoute = createRoute({
	getParentRoute: () => rootRoute,
	path: "/jobs",
	component: JobsLayout,
});

const jobsOverviewRoute = createRoute({
	getParentRoute: () => jobsRoute,
	path: "/",
	component: JobsOverviewPage,
});

const jobRunsRoute = createRoute({
	getParentRoute: () => jobsRoute,
	path: "runs",
	validateSearch: (input: Record<string, unknown>) =>
		jobRunsSearchSchema.parse(input),
	component: JobRunsPage,
});

// A sibling of the feed rather than its child, so the feed needs no outlet and the job page drops the tab row.
const jobDetailRoute = createRoute({
	getParentRoute: () => jobsRoute,
	path: "runs/$queue/$id",
	validateSearch: (input: Record<string, unknown>) =>
		jobDetailSearchSchema.parse(input),
	component: JobDetailPage,
});

const jobErrorsRoute = createRoute({
	getParentRoute: () => jobsRoute,
	path: "errors",
	component: JobErrorsPage,
});

const jobMetricsRoute = createRoute({
	getParentRoute: () => jobsRoute,
	path: "metrics",
	component: JobMetricsPage,
});

const jobSchedulersRoute = createRoute({
	getParentRoute: () => jobsRoute,
	path: "schedulers",
	validateSearch: (input: Record<string, unknown>) =>
		jobSchedulersSearchSchema.parse(input),
	component: JobSchedulersPage,
});

// Code-based routes: the set is small, every page loads eagerly, and the tree stays greppable.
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
	benefitsRoute.addChildren([benefitsListRoute, benefitDetailRoute]),
	benefitGrantsRoute.addChildren([
		benefitGrantsListRoute,
		benefitGrantDetailRoute,
	]),
	paymentIntentsRoute.addChildren([
		paymentIntentsListRoute,
		paymentIntentDetailRoute,
	]),
	transactionsRoute.addChildren([
		transactionsListRoute,
		transactionDetailRoute,
	]),
	receiptsRoute.addChildren([receiptsListRoute, receiptDetailRoute]),
	paymentMethodsRoute.addChildren([
		paymentMethodsListRoute,
		paymentMethodDetailRoute,
	]),
	eventsRoute.addChildren([eventsListRoute, eventDetailRoute]),
	webhooksRoute.addChildren([webhooksListRoute, webhookDetailRoute]),
	webhookDeliveriesRoute.addChildren([webhookDeliveryDetailRoute]),
	logsRoute,
	testClocksRoute.addChildren([testClocksListRoute, testClockDetailRoute]),
	jobsRoute.addChildren([
		jobsOverviewRoute,
		jobRunsRoute,
		jobDetailRoute,
		jobErrorsRoute,
		jobMetricsRoute,
		jobSchedulersRoute,
	]),
	databaseRoute.addChildren([
		databaseIndexRoute,
		databaseConsoleRoute,
		databaseTableRoute,
	]),
]);

// Repeated params, not the default JSON blob, so address-bar URLs match what `encodeRowsQuery` and the connector produce.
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
		basepath: import.meta.env.VITE_STUDIO_BASEPATH ?? "/",
		// Hash routing lets a static host that cannot rewrite every path to index.html serve the UI.
		// Otherwise the router picks its own default, which stays history-less outside a browser.
		history:
			import.meta.env.VITE_STUDIO_HISTORY === "hash"
				? createHashHistory()
				: undefined,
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
