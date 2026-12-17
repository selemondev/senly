import {
	createHashHistory,
	createRoute,
	createRouter,
	redirect,
} from "@tanstack/react-router";

import { lazyRoute } from "./lib/route-chunks";
import { rootRoute } from "./router-root";
import { benefitGrantsSearchSchema } from "./routes/benefit-grants/search";
import { benefitsSearchSchema } from "./routes/benefits/search";
import { checkoutSessionsSearchSchema } from "./routes/checkout-sessions/search";
import { creditNotesSearchSchema } from "./routes/credit-notes/search";
import {
	customerDetailSearchSchema,
	customersSearchSchema,
	type CustomerDetailTab,
} from "./routes/customers/search";
import { consoleSearchSchema } from "./routes/database/console/search";
import {
	diagramSearchSchema,
	tableSearchSchema,
} from "./routes/database/search";
import { discountsSearchSchema } from "./routes/discounts/search";
import { eventsSearchSchema } from "./routes/events/search";
import { invoicesSearchSchema } from "./routes/invoices/search";
import {
	jobDetailSearchSchema,
	jobRunsSearchSchema,
	jobSchedulersSearchSchema,
} from "./routes/jobs/search";
import { logsSearchSchema } from "./routes/logs/view";
import { metersSearchSchema } from "./routes/meters/search";
import { paymentIntentsSearchSchema } from "./routes/payment-intents/search";
import { paymentLinksSearchSchema } from "./routes/payment-links/search";
import { paymentMethodsSearchSchema } from "./routes/payment-methods/search";
import { payoutsSearchSchema } from "./routes/payouts/search";
import { pricesSearchSchema } from "./routes/prices/search";
import { productsSearchSchema } from "./routes/products/search";
import { promotionCodesSearchSchema } from "./routes/promotion-codes/search";
import { receiptsSearchSchema } from "./routes/receipts/search";
import { subscriptionsSearchSchema } from "./routes/subscriptions/search";
import { testClocksSearchSchema } from "./routes/test-clocks/search";
import { transactionsSearchSchema } from "./routes/transactions/search";
import { usageEventsSearchSchema } from "./routes/usage-events/search";
import { webhooksSearchSchema } from "./routes/webhooks/search";
import { x402PaymentsSearchSchema } from "./routes/x402-payments/format";
import { NotFoundPage } from "./shell/not-found";
import { RouteError } from "./shell/route-error";

const indexRoute = createRoute({
	getParentRoute: () => rootRoute,
	path: "/",
	beforeLoad: () => {
		throw redirect({
			to: "/customers",
			search: customersSearchSchema.parse({}),
			replace: true,
		});
	},
});

const databaseRoute = createRoute({
	getParentRoute: () => rootRoute,
	path: "/database",
	component: lazyRoute(
		() => import("./router-database.lazy"),
		"DatabaseLayout",
	),
});

const databaseIndexRoute = createRoute({
	getParentRoute: () => databaseRoute,
	path: "/",
	component: lazyRoute(
		() => import("./router-database.lazy"),
		"DatabaseIndexPage",
	),
});

const canvasRoute = createRoute({
	getParentRoute: () => databaseRoute,
	path: "schema/canvas",
	validateSearch: (input) => diagramSearchSchema.parse(input),
	component: lazyRoute(() => import("./routes/database/canvas"), "CanvasPage"),
});

const diagramRoute = createRoute({
	getParentRoute: () => databaseRoute,
	path: "schema/map",
	validateSearch: (input) => diagramSearchSchema.parse(input),
	component: lazyRoute(
		() => import("./routes/database/diagram"),
		"DiagramPage",
	),
});

const databaseConsoleRoute = createRoute({
	getParentRoute: () => databaseRoute,
	path: "console",
	validateSearch: (input) => consoleSearchSchema.parse(input),
	component: lazyRoute(
		() => import("./router-database.lazy"),
		"SqlConsolePage",
	),
});

const databaseTableRoute = createRoute({
	getParentRoute: () => databaseRoute,
	path: "$table",
	validateSearch: (input) => tableSearchSchema.parse(input),
	component: lazyRoute(
		() => import("./router-database.lazy"),
		"DatabaseTablePage",
	),
});

const customersRoute = createRoute({
	getParentRoute: () => rootRoute,
	path: "/customers",
});

const customersListRoute = createRoute({
	getParentRoute: () => customersRoute,
	path: "/",
	validateSearch: (input) => customersSearchSchema.parse(input),
	component: lazyRoute(
		() => import("./router-domain.lazy"),
		"CustomersListPage",
	),
});

export type { CustomerDetailTab };

const customerDetailRoute = createRoute({
	getParentRoute: () => customersRoute,
	path: "$id",
	validateSearch: customerDetailSearchSchema,
	component: lazyRoute(
		() => import("./router-domain.lazy"),
		"CustomerDetailPage",
	),
});

const productsRoute = createRoute({
	getParentRoute: () => rootRoute,
	path: "/products",
});

const productsListRoute = createRoute({
	getParentRoute: () => productsRoute,
	path: "/",
	validateSearch: (input) => productsSearchSchema.parse(input),
	component: lazyRoute(
		() => import("./router-domain.lazy"),
		"ProductsListPage",
	),
});

const productDetailRoute = createRoute({
	getParentRoute: () => productsRoute,
	path: "$id",
	component: lazyRoute(
		() => import("./router-domain.lazy"),
		"ProductDetailPage",
	),
});

const pricesRoute = createRoute({
	getParentRoute: () => rootRoute,
	path: "/prices",
});

const pricesListRoute = createRoute({
	getParentRoute: () => pricesRoute,
	path: "/",
	validateSearch: (input) => pricesSearchSchema.parse(input),
	component: lazyRoute(() => import("./router-domain.lazy"), "PricesListPage"),
});

const priceDetailRoute = createRoute({
	getParentRoute: () => pricesRoute,
	path: "$id",
	component: lazyRoute(() => import("./router-domain.lazy"), "PriceDetailPage"),
});

const discountsRoute = createRoute({
	getParentRoute: () => rootRoute,
	path: "/discounts",
});

const discountsListRoute = createRoute({
	getParentRoute: () => discountsRoute,
	path: "/",
	validateSearch: (input) => discountsSearchSchema.parse(input),
	component: lazyRoute(
		() => import("./router-domain.lazy"),
		"DiscountsListPage",
	),
});

const discountDetailRoute = createRoute({
	getParentRoute: () => discountsRoute,
	path: "$id",
	component: lazyRoute(
		() => import("./router-domain.lazy"),
		"DiscountDetailPage",
	),
});

const invoicesRoute = createRoute({
	getParentRoute: () => rootRoute,
	path: "/invoices",
});

const invoicesListRoute = createRoute({
	getParentRoute: () => invoicesRoute,
	path: "/",
	validateSearch: (input) => invoicesSearchSchema.parse(input),
	component: lazyRoute(
		() => import("./router-domain.lazy"),
		"InvoicesListPage",
	),
});

const invoiceDetailRoute = createRoute({
	getParentRoute: () => invoicesRoute,
	path: "$id",
	component: lazyRoute(
		() => import("./router-domain.lazy"),
		"InvoiceDetailPage",
	),
});

const creditNotesRoute = createRoute({
	getParentRoute: () => rootRoute,
	path: "/credit-notes",
});

const creditNotesListRoute = createRoute({
	getParentRoute: () => creditNotesRoute,
	path: "/",
	validateSearch: (input) => creditNotesSearchSchema.parse(input),
	component: lazyRoute(
		() => import("./router-domain.lazy"),
		"CreditNotesListPage",
	),
});

const creditNoteDetailRoute = createRoute({
	getParentRoute: () => creditNotesRoute,
	path: "$id",
	component: lazyRoute(
		() => import("./router-domain.lazy"),
		"CreditNoteDetailPage",
	),
});

const payoutsRoute = createRoute({
	getParentRoute: () => rootRoute,
	path: "/payouts",
});

const payoutsListRoute = createRoute({
	getParentRoute: () => payoutsRoute,
	path: "/",
	validateSearch: (input) => payoutsSearchSchema.parse(input),
	component: lazyRoute(() => import("./router-domain.lazy"), "PayoutsListPage"),
});

const payoutDetailRoute = createRoute({
	getParentRoute: () => payoutsRoute,
	path: "$id",
	component: lazyRoute(
		() => import("./router-domain.lazy"),
		"PayoutDetailPage",
	),
});

const x402PaymentsRoute = createRoute({
	getParentRoute: () => rootRoute,
	path: "/x402-payments",
});

const x402PaymentsListRoute = createRoute({
	getParentRoute: () => x402PaymentsRoute,
	path: "/",
	validateSearch: x402PaymentsSearchSchema,
	component: lazyRoute(
		() => import("./router-domain.lazy"),
		"X402PaymentsListPage",
	),
});

const x402PaymentDetailRoute = createRoute({
	getParentRoute: () => x402PaymentsRoute,
	path: "$id",
	component: lazyRoute(
		() => import("./router-domain.lazy"),
		"X402PaymentDetailPage",
	),
});

const subscriptionsRoute = createRoute({
	getParentRoute: () => rootRoute,
	path: "/subscriptions",
});

const subscriptionsListRoute = createRoute({
	getParentRoute: () => subscriptionsRoute,
	path: "/",
	validateSearch: (input) => subscriptionsSearchSchema.parse(input),
	component: lazyRoute(
		() => import("./router-domain.lazy"),
		"SubscriptionsListPage",
	),
});

const subscriptionDetailRoute = createRoute({
	getParentRoute: () => subscriptionsRoute,
	path: "$id",
	component: lazyRoute(
		() => import("./router-domain.lazy"),
		"SubscriptionDetailPage",
	),
});

const checkoutSessionsRoute = createRoute({
	getParentRoute: () => rootRoute,
	path: "/checkout-sessions",
});

const checkoutSessionsListRoute = createRoute({
	getParentRoute: () => checkoutSessionsRoute,
	path: "/",
	validateSearch: (input) => checkoutSessionsSearchSchema.parse(input),
	component: lazyRoute(
		() => import("./router-domain.lazy"),
		"CheckoutSessionsListPage",
	),
});

const checkoutSessionDetailRoute = createRoute({
	getParentRoute: () => checkoutSessionsRoute,
	path: "$id",
	component: lazyRoute(
		() => import("./router-domain.lazy"),
		"CheckoutSessionDetailPage",
	),
});

const paymentLinksRoute = createRoute({
	getParentRoute: () => rootRoute,
	path: "/payment-links",
	validateSearch: (input) => paymentLinksSearchSchema.parse(input),
	component: lazyRoute(
		() => import("./router-domain.lazy"),
		"PaymentLinksListPage",
	),
});

const promotionCodesRoute = createRoute({
	getParentRoute: () => rootRoute,
	path: "/promotion-codes",
	validateSearch: (input) => promotionCodesSearchSchema.parse(input),
	component: lazyRoute(
		() => import("./router-domain.lazy"),
		"PromotionCodesListPage",
	),
});

const metersRoute = createRoute({
	getParentRoute: () => rootRoute,
	path: "/meters",
});

const metersListRoute = createRoute({
	getParentRoute: () => metersRoute,
	path: "/",
	validateSearch: (input) => metersSearchSchema.parse(input),
	component: lazyRoute(() => import("./router-domain.lazy"), "MetersListPage"),
});

const meterDetailRoute = createRoute({
	getParentRoute: () => metersRoute,
	path: "$id",
	component: lazyRoute(() => import("./router-domain.lazy"), "MeterDetailPage"),
});

const usageEventsRoute = createRoute({
	getParentRoute: () => rootRoute,
	path: "/usage-events",
	validateSearch: (input) => usageEventsSearchSchema.parse(input),
	component: lazyRoute(
		() => import("./router-domain.lazy"),
		"UsageEventsListPage",
	),
});

const benefitsRoute = createRoute({
	getParentRoute: () => rootRoute,
	path: "/benefits",
});

const benefitsListRoute = createRoute({
	getParentRoute: () => benefitsRoute,
	path: "/",
	validateSearch: (input) => benefitsSearchSchema.parse(input),
	component: lazyRoute(
		() => import("./router-domain.lazy"),
		"BenefitsListPage",
	),
});

const benefitDetailRoute = createRoute({
	getParentRoute: () => benefitsRoute,
	path: "$id",
	component: lazyRoute(
		() => import("./router-domain.lazy"),
		"BenefitDetailPage",
	),
});

const benefitGrantsRoute = createRoute({
	getParentRoute: () => rootRoute,
	path: "/benefit-grants",
});

const benefitGrantsListRoute = createRoute({
	getParentRoute: () => benefitGrantsRoute,
	path: "/",
	validateSearch: (input) => benefitGrantsSearchSchema.parse(input),
	component: lazyRoute(
		() => import("./router-domain.lazy"),
		"BenefitGrantsListPage",
	),
});

const benefitGrantDetailRoute = createRoute({
	getParentRoute: () => benefitGrantsRoute,
	path: "$id",
	component: lazyRoute(
		() => import("./router-domain.lazy"),
		"BenefitGrantDetailPage",
	),
});

const paymentIntentsRoute = createRoute({
	getParentRoute: () => rootRoute,
	path: "/payment-intents",
});

const paymentIntentsListRoute = createRoute({
	getParentRoute: () => paymentIntentsRoute,
	path: "/",
	validateSearch: (input) => paymentIntentsSearchSchema.parse(input),
	component: lazyRoute(
		() => import("./router-domain.lazy"),
		"PaymentIntentsListPage",
	),
});

const paymentIntentDetailRoute = createRoute({
	getParentRoute: () => paymentIntentsRoute,
	path: "$id",
	component: lazyRoute(
		() => import("./router-domain.lazy"),
		"PaymentIntentDetailPage",
	),
});

const transactionsRoute = createRoute({
	getParentRoute: () => rootRoute,
	path: "/transactions",
});

const transactionsListRoute = createRoute({
	getParentRoute: () => transactionsRoute,
	path: "/",
	validateSearch: (input) => transactionsSearchSchema.parse(input),
	component: lazyRoute(
		() => import("./router-domain.lazy"),
		"TransactionsListPage",
	),
});

const transactionDetailRoute = createRoute({
	getParentRoute: () => transactionsRoute,
	path: "$id",
	component: lazyRoute(
		() => import("./router-domain.lazy"),
		"TransactionDetailPage",
	),
});

const receiptsRoute = createRoute({
	getParentRoute: () => rootRoute,
	path: "/receipts",
});

const receiptsListRoute = createRoute({
	getParentRoute: () => receiptsRoute,
	path: "/",
	validateSearch: (input) => receiptsSearchSchema.parse(input),
	component: lazyRoute(
		() => import("./router-domain.lazy"),
		"ReceiptsListPage",
	),
});

const receiptDetailRoute = createRoute({
	getParentRoute: () => receiptsRoute,
	path: "$id",
	component: lazyRoute(
		() => import("./router-domain.lazy"),
		"ReceiptDetailPage",
	),
});

const refundsRoute = createRoute({
	getParentRoute: () => rootRoute,
	path: "/refunds",
});

const refundsIndexRoute = createRoute({
	getParentRoute: () => refundsRoute,
	path: "/",
	beforeLoad: () => {
		throw redirect({
			to: "/payment-intents",
			search: paymentIntentsSearchSchema.parse({}),
		});
	},
});

const refundDetailRoute = createRoute({
	getParentRoute: () => refundsRoute,
	path: "$id",
	component: lazyRoute(
		() => import("./router-domain.lazy"),
		"RefundDetailPage",
	),
});

const paymentMethodsRoute = createRoute({
	getParentRoute: () => rootRoute,
	path: "/payment-methods",
});

const paymentMethodsListRoute = createRoute({
	getParentRoute: () => paymentMethodsRoute,
	path: "/",
	validateSearch: (input) => paymentMethodsSearchSchema.parse(input),
	component: lazyRoute(
		() => import("./router-domain.lazy"),
		"PaymentMethodsListPage",
	),
});

const paymentMethodDetailRoute = createRoute({
	getParentRoute: () => paymentMethodsRoute,
	path: "$id",
	component: lazyRoute(
		() => import("./router-domain.lazy"),
		"PaymentMethodDetailPage",
	),
});

const eventsRoute = createRoute({
	getParentRoute: () => rootRoute,
	path: "/events",
});

const eventsListRoute = createRoute({
	getParentRoute: () => eventsRoute,
	path: "/",
	validateSearch: (input) => eventsSearchSchema.parse(input),
	component: lazyRoute(() => import("./router-domain.lazy"), "EventsListPage"),
});

const eventDetailRoute = createRoute({
	getParentRoute: () => eventsRoute,
	path: "$id",
	component: lazyRoute(() => import("./router-domain.lazy"), "EventDetailPage"),
});

const webhooksRoute = createRoute({
	getParentRoute: () => rootRoute,
	path: "/webhooks",
});

const webhooksListRoute = createRoute({
	getParentRoute: () => webhooksRoute,
	path: "/",
	validateSearch: (input) => webhooksSearchSchema.parse(input),
	component: lazyRoute(
		() => import("./router-domain.lazy"),
		"WebhooksListPage",
	),
});

const webhookDetailRoute = createRoute({
	getParentRoute: () => webhooksRoute,
	path: "$id",
	component: lazyRoute(
		() => import("./router-domain.lazy"),
		"WebhookEndpointDetailPage",
	),
});

const webhookDeliveriesRoute = createRoute({
	getParentRoute: () => rootRoute,
	path: "/webhook-deliveries",
});

const webhookDeliveriesIndexRoute = createRoute({
	getParentRoute: () => webhookDeliveriesRoute,
	path: "/",
	beforeLoad: () => {
		throw redirect({
			to: "/webhooks",
			search: webhooksSearchSchema.parse({ view: "deliveries" }),
		});
	},
});

const webhookDeliveryDetailRoute = createRoute({
	getParentRoute: () => webhookDeliveriesRoute,
	path: "$id",
	component: lazyRoute(
		() => import("./router-domain.lazy"),
		"WebhookDeliveryDetailPage",
	),
});

const logsRoute = createRoute({
	getParentRoute: () => rootRoute,
	path: "/logs",
	validateSearch: (input) => logsSearchSchema.parse(input),
	component: lazyRoute(() => import("./routes/logs/index"), "LogsPage"),
});

const testClocksRoute = createRoute({
	getParentRoute: () => rootRoute,
	path: "/test-clocks",
});

const testClocksListRoute = createRoute({
	getParentRoute: () => testClocksRoute,
	validateSearch: (input) => testClocksSearchSchema.parse(input),
	path: "/",
	component: lazyRoute(
		() => import("./router-domain.lazy"),
		"TestClocksListPage",
	),
});

const testClockDetailRoute = createRoute({
	getParentRoute: () => testClocksRoute,
	path: "$id",
	component: lazyRoute(
		() => import("./router-domain.lazy"),
		"TestClockDetailPage",
	),
});

const jobsRoute = createRoute({
	getParentRoute: () => rootRoute,
	path: "/jobs",
	component: lazyRoute(() => import("./router-jobs.lazy"), "JobsLayout"),
});

const jobsOverviewRoute = createRoute({
	getParentRoute: () => jobsRoute,
	path: "/",
	component: lazyRoute(() => import("./router-jobs.lazy"), "JobsOverviewPage"),
});

const jobRunsRoute = createRoute({
	getParentRoute: () => jobsRoute,
	path: "runs",
	validateSearch: (input) => jobRunsSearchSchema.parse(input),
	component: lazyRoute(() => import("./router-jobs.lazy"), "JobRunsPage"),
});

const jobDetailRoute = createRoute({
	getParentRoute: () => jobsRoute,
	path: "runs/$queue/$id",
	validateSearch: (input) => jobDetailSearchSchema.parse(input),
	component: lazyRoute(() => import("./router-jobs.lazy"), "JobDetailPage"),
});

const jobErrorsRoute = createRoute({
	getParentRoute: () => jobsRoute,
	path: "errors",
	component: lazyRoute(() => import("./router-jobs.lazy"), "JobErrorsPage"),
});

const jobMetricsRoute = createRoute({
	getParentRoute: () => jobsRoute,
	path: "metrics",
	component: lazyRoute(() => import("./router-jobs.lazy"), "JobMetricsPage"),
});

const jobSchedulersRoute = createRoute({
	getParentRoute: () => jobsRoute,
	path: "schedulers",
	validateSearch: (input) => jobSchedulersSearchSchema.parse(input),
	component: lazyRoute(() => import("./router-jobs.lazy"), "JobSchedulersPage"),
});

const routeTree = rootRoute.addChildren([
	indexRoute,
	customersRoute.addChildren([customersListRoute, customerDetailRoute]),
	productsRoute.addChildren([productsListRoute, productDetailRoute]),
	pricesRoute.addChildren([pricesListRoute, priceDetailRoute]),
	discountsRoute.addChildren([discountsListRoute, discountDetailRoute]),
	invoicesRoute.addChildren([invoicesListRoute, invoiceDetailRoute]),
	creditNotesRoute.addChildren([creditNotesListRoute, creditNoteDetailRoute]),
	payoutsRoute.addChildren([payoutsListRoute, payoutDetailRoute]),
	x402PaymentsRoute.addChildren([
		x402PaymentsListRoute,
		x402PaymentDetailRoute,
	]),
	subscriptionsRoute.addChildren([
		subscriptionsListRoute,
		subscriptionDetailRoute,
	]),
	checkoutSessionsRoute.addChildren([
		checkoutSessionsListRoute,
		checkoutSessionDetailRoute,
	]),
	paymentLinksRoute,
	promotionCodesRoute,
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
	refundsRoute.addChildren([refundsIndexRoute, refundDetailRoute]),
	paymentMethodsRoute.addChildren([
		paymentMethodsListRoute,
		paymentMethodDetailRoute,
	]),
	eventsRoute.addChildren([eventsListRoute, eventDetailRoute]),
	webhooksRoute.addChildren([webhooksListRoute, webhookDetailRoute]),
	webhookDeliveriesRoute.addChildren([
		webhookDeliveriesIndexRoute,
		webhookDeliveryDetailRoute,
	]),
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
		diagramRoute,
		canvasRoute,
		databaseConsoleRoute,
		databaseTableRoute,
	]),
]);

type StudioSearchValue =
	| string
	| number
	| boolean
	| null
	| undefined
	| ReadonlyArray<StudioSearchValue>
	| { readonly [key: string]: StudioSearchValue };

const parseStudioSearch = (searchStr: string) => {
	const params = new URLSearchParams(
		searchStr.startsWith("?") ? searchStr.slice(1) : searchStr,
	);
	const entries: Array<[string, string | string[]]> = [];
	const seen = new Set<string>();
	for (const key of params.keys()) {
		if (seen.has(key)) continue;
		seen.add(key);
		const values = params.getAll(key);
		const first = values[0];
		if (first !== undefined) {
			entries.push([key, values.length > 1 ? values : first]);
		}
	}
	return Object.fromEntries(entries);
};

const stringifyStudioSearch = (
	search: Readonly<Record<string, StudioSearchValue>>,
): string => {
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
		history:
			import.meta.env.VITE_STUDIO_HISTORY === "hash"
				? createHashHistory()
				: undefined,
		parseSearch: parseStudioSearch,
		stringifySearch: stringifyStudioSearch,
		defaultNotFoundComponent: NotFoundPage,
		defaultErrorComponent: RouteError,
		defaultPreload: "intent",
	});

declare module "@tanstack/react-router" {
	interface Register {
		router: ReturnType<typeof createStudioRouter>;
	}

	interface HistoryState {
		from?: "list";
	}
}
