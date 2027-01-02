import { formatMoney, isCurrency, money, parseCurrency } from "@senly/shared";
import * as z from "zod/mini";

import { isAbortError } from "./checkout-client";
import {
	type CheckoutClient,
	type CreateCheckoutClientInput,
	createCheckoutClient,
} from "./checkout-client-store";
import type {
	CustomerPortalPlanChange,
	CustomerPortalBalance,
	CustomerPortalCollection,
	CustomerPortalCustomer,
	CustomerPortalInvoice,
	CustomerPortalInvoiceStatus,
	CustomerPortalPaymentMethod,
	CustomerPortalSubscription,
	CustomerPortalSubscriptionStatus,
} from "./customer-portal";
import {
	CUSTOMER_PORTAL_DEFAULTS,
	portalBillingInterval,
} from "./customer-portal";
import { DEFAULT_NETWORKS } from "./networks";
import { novemberPaymentNetwork } from "./portal-compatibility";
import type { UsageMeter } from "./usage-meters";
import { maskPhone } from "./validation";

export type CustomerPortalClientStatus =
	| "loading"
	| "ready"
	| "expired"
	| "error";

type PortalSubscription = CustomerPortalSubscription & {
	id: string;
	collection: CustomerPortalCollection;
	paymentMethodId: string | null;
};

export type CustomerPortalData = {
	/** Absent on November servers. A null value means no phone confirmation is available. */
	phoneConfirmation?: { label: string; amount: string } | null;
	customer: CustomerPortalCustomer;
	/** The merchant's name, shown as the portal title; null when the merchant has none. */
	merchantName: string | null;
	/** The customer's live subscription; its `id` is what `cancelSubscription` and `resumeSubscription` take. */
	subscription?: PortalSubscription;
	paymentMethods: (CustomerPortalPaymentMethod & { id: string })[];
	invoices: CustomerPortalInvoice[];
	/** Credit balances, one entry per currency, never summed across currencies. */
	balances: CustomerPortalBalance[];
	/** Metered usage over the current period; absent when no meter has usage to show. */
	usage?: UsageMeter[];
};

export type CustomerPortalAction =
	| "change_plan"
	| "cancel"
	| "resume"
	| "pay"
	| "make_default"
	| "add_method";

/** A number waiting on, or refused at, the confirmation prompt sent when it is added. `phone` is masked; `amount` is formatted. */
export type CustomerPortalMethodConfirmation =
	| { status: "awaiting_approval"; phone: string; amount: string | null }
	| { status: "not_approved"; phone: string };

export type CustomerPortalClientSnapshot = {
	status: CustomerPortalClientStatus;
	data: CustomerPortalData | null;
	pending: { action: CustomerPortalAction; id: string } | null;
	actionError: string | null;
	methodConfirmation: CustomerPortalMethodConfirmation | null;
};

/** The store behind CustomerPortal's `client` prop: the portal session's data and the actions a customer can take on it. */
export type CustomerPortalClient = {
	getSnapshot(): CustomerPortalClientSnapshot;
	subscribe(listener: () => void): () => void;
	/** Loads every portal section again. A 401 or 404 sets `expired`; any other failure sets `error` and keeps the last data. */
	refresh(): Promise<void>;
	/** The direct link to an invoice's PDF. */
	invoicePdfUrl(invoiceId: string): string;
	/** Creates a pay token for an open invoice and resolves a `CheckoutClient` that pays it inline; rejects after setting `actionError` when it fails. */
	invoiceCheckout(invoiceId: string): Promise<CheckoutClient>;
	/** Sets the subscription to cancel at period end, then refreshes. Failures land in `actionError`. */
	cancelSubscription(subscriptionId: string): Promise<void>;
	changePlan(subscriptionId: string, priceId: string): Promise<void>;
	/** Clears a scheduled cancellation, then refreshes. Failures land in `actionError`. */
	resumeSubscription(subscriptionId: string): Promise<void>;
	/** Makes a saved payment method the default, then refreshes. Failures land in `actionError`. */
	makeDefaultPaymentMethod(paymentMethodId: string): Promise<void>;
	/** Adds a phone number. When the number needs a confirmation prompt, `methodConfirmation` tracks it until the new method appears or 120 seconds pass. Failures land in `actionError`. */
	addPaymentMethod(phoneNumber: string): Promise<void>;
	/** Hides `methodConfirmation`. A prompt approved later still shows the new method. */
	dismissMethodConfirmation(): void;
	destroy(): void;
};

export type CustomerPortalFetch = (
	input: string,
	init?: RequestInit,
) => Promise<Response>;

export type CreateCustomerPortalClientInput = {
	apiURL: string;
	token: string;
	fetch?: CustomerPortalFetch;
	popups?: CreateCheckoutClientInput["popups"];
	/** Locale for money and dates. Defaults to the runtime locale. */
	locales?: string;
	/** Time zone for dates. Defaults to the runtime time zone. */
	timeZone?: string;
};

export const CUSTOMER_PORTAL_ACTION_ERRORS = {
	change_plan:
		"The plan could not be changed. Refresh your subscription and try again.",
	cancel: "The plan could not be canceled. Try again.",
	resume: "The plan could not be resumed. Try again.",
	pay: "The invoice could not be opened for payment. Try again.",
	make_default: "The payment method could not be made the default. Try again.",
	add_method: "The number could not be added. Try again.",
} satisfies Readonly<{ [Action in CustomerPortalAction]: string }>;

const PORTAL_INVOICE_LIMIT = 100;

const METHOD_POLL_MS = 3_000;
const METHOD_APPROVAL_WINDOW_MS = 120_000;

const SUBSCRIPTION_STATUSES = new Map<string, CustomerPortalSubscriptionStatus>(
	[
		["ACTIVE", "active"],
		["TRIALING", "trialing"],
		["PAST_DUE", "past_due"],
		["UNPAID", "past_due"],
	],
);

type WireCustomer = {
	name?: string | null;
	email?: string | null;
	phone_number?: string | null;
};

const confirmationText = z.string().check(z.trim(), z.minLength(1));
const phoneConfirmation = z.object({
	network: confirmationText,
	label: confirmationText,
	currency: z.string().check(z.refine(isCurrency)),
	amount: z.int().check(z.positive()),
});

type WireSummary = {
	phone_confirmation?: unknown;
	customer?: WireCustomer;
	merchant?: { name?: string | null };
	balances?: { [currency: string]: number } | null;
};

type WirePaymentMethod = {
	id?: string;
	provider?: string;
	network?: { id: string; label: string; currency?: string };
	phone_number?: string;
	is_default?: boolean;
};

type WireInvoice = {
	id?: string;
	number?: string | null;
	status?: string;
	currency?: string;
	total?: number;
	due_date?: number | null;
	created_at?: number;
	finalized_at?: number | null;
};

type WireSubscriptionItem = {
	price_id?: string;
	product_name?: string | null;
	unit_amount?: number | null;
	currency?: string;
	billing_interval?: string | null;
	billing_interval_count?: number | null;
	quantity?: number;
	billable_quantity?: number;
};

const changeRequestSchema = z.object({
	from_price_id: z.string(),
	price_id: z.string(),
	quantity: z.int(),
	period_end: z.int(),
	apply_at: z.enum(["now", "period_end"]),
});
type ChangeRequest = z.infer<typeof changeRequestSchema>;
const optionSchema = z.extend(changeRequestSchema, {
	product_name: z.string(),
	currency: z.string(),
	unit_amount: z.int(),
	kind: z.enum(["upgrade", "downgrade", "switch"]),
});
type WireSubscription = {
	plan_changes?: z.infer<typeof optionSchema>[];
	scheduled_plan?: z.infer<typeof optionSchema>;
	id?: string;
	status?: string;
	items?: WireSubscriptionItem[];
	current_period_end?: number;
	trial_end?: number | null;
	cancel_at_period_end?: boolean;
	payment_method_id?: string | null;
};

type WireMeterUsage = {
	meter_id?: string;
	meter_name?: string;
	subscription_id?: string;
	period_end?: number;
	measured_usage?: number;
	available_credits?: number;
	billable_usage?: number;
};

type WireList<Item> = { data?: Item[] } | null;

type WirePayResponse = { token?: string } | null;

type WirePaymentMethodCreate = { phone_number: string };

type WireMethodConfirmation = {
	phone_number?: string;
	amount?: number;
	currency?: string;
} | null;

class PortalHttpError extends Error {
	readonly status: number;

	constructor(status: number) {
		super(`HTTP ${status}`);
		this.status = status;
	}
}

const isExpiredError = (error: Error): boolean =>
	error instanceof PortalHttpError &&
	(error.status === 401 || error.status === 404);

type Formatters = {
	money(amount: number, currency: string): string;
	date(seconds: number): string;
};

function createFormatters(locales?: string, timeZone?: string): Formatters {
	const dates = new Intl.DateTimeFormat(locales, {
		dateStyle: "medium",
		timeZone,
	});
	return {
		money(amount, currency) {
			const code = currency.trim().toUpperCase();
			try {
				return formatMoney(money(amount, parseCurrency(code)), locales);
			} catch {
				return `${code} ${amount}`;
			}
		},
		date: (seconds) => dates.format(new Date(seconds * 1000)),
	};
}

function mapCustomer(raw: WireCustomer | undefined): CustomerPortalCustomer {
	return {
		name: raw?.name ?? raw?.phone_number ?? "",
		email: raw?.email ?? "",
	};
}

function mapBalances(raw: WireSummary["balances"]): CustomerPortalBalance[] {
	if (!raw) return [];
	return Object.entries(raw)
		.filter(([, amount]) => Number.isSafeInteger(amount))
		.map(([currency, amount]) => ({ currency, amount }));
}

function mapPaymentMethods(
	raw: readonly WirePaymentMethod[],
): (CustomerPortalPaymentMethod & { id: string })[] {
	return raw.flatMap((method) => {
		if (!method.id) return [];
		const network = method.network ?? novemberPaymentNetwork(method.provider);
		const label =
			DEFAULT_NETWORKS.find(({ id }) => id === network?.id)?.label ??
			network?.label ??
			CUSTOMER_PORTAL_DEFAULTS.methodLabel;
		const currency = network?.currency;
		const mapped: CustomerPortalPaymentMethod & { id: string } = {
			id: method.id,
			label,
			network: { label },
			isDefault: method.is_default === true,
			chargeable: true,
		};
		if (method.phone_number) mapped.detail = method.phone_number;
		if (currency) mapped.currency = currency;
		return [mapped];
	});
}

function invoiceStatus(
	raw: WireInvoice,
	nowSeconds: number,
): CustomerPortalInvoiceStatus | null {
	switch (raw.status) {
		case "PAID":
			return "paid";
		case "VOID":
			return "void";
		case "UNCOLLECTIBLE":
			return "uncollectible";
		case "OPEN":
			return raw.due_date != null && raw.due_date < nowSeconds
				? "overdue"
				: "open";
		default:
			return null;
	}
}

function mapInvoices(
	raw: readonly WireInvoice[],
	format: Formatters,
	nowSeconds: number,
): CustomerPortalInvoice[] {
	return raw.flatMap((invoice) => {
		const status = invoiceStatus(invoice, nowSeconds);
		const issuedAt = invoice.finalized_at ?? invoice.created_at;
		if (
			!invoice.id ||
			!status ||
			!invoice.currency ||
			invoice.total === undefined ||
			issuedAt === undefined
		) {
			return [];
		}
		const mapped: CustomerPortalInvoice = {
			id: invoice.id,
			number: invoice.number ?? invoice.id,
			date: format.date(issuedAt),
			amount: format.money(invoice.total, invoice.currency),
			status,
		};
		if (invoice.due_date != null)
			mapped.dueDate = format.date(invoice.due_date);
		return [mapped];
	});
}

function mapSubscription(
	raw: readonly WireSubscription[],
	format: Formatters,
	changes: Map<string, ChangeRequest>,
): PortalSubscription | undefined {
	for (const subscription of raw) {
		const status = SUBSCRIPTION_STATUSES.get(subscription.status ?? "");
		if (!subscription.id || !status) continue;
		const items = subscription.items ?? [];
		const priced = items.find(
			(item) => item.currency && item.unit_amount != null,
		);
		const currency = priced?.currency;
		let amount = 0;
		for (const item of items) {
			if (item.currency === currency && item.unit_amount != null) {
				amount +=
					item.unit_amount * (item.billable_quantity ?? item.quantity ?? 1);
			}
		}
		const names = items.flatMap((item) =>
			item.product_name ? [item.product_name] : [],
		);
		const cancelAtPeriodEnd = subscription.cancel_at_period_end === true;
		const mapped: PortalSubscription = {
			id: subscription.id,
			planName: names.join(" + "),
			status,
			amount: currency ? format.money(Math.round(amount), currency) : "",
			interval: portalBillingInterval(priced?.billing_interval),
			intervalCount: priced?.billing_interval_count ?? 1,
			cancelAtPeriodEnd,
			collection: "invoice",
			paymentMethodId: subscription.payment_method_id ?? null,
		};
		function mapPlan(
			raw: z.infer<typeof optionSchema>,
			scheduled: boolean,
		): CustomerPortalPlanChange[] {
			const parsed = optionSchema.safeParse(raw);
			if (!parsed.success) return [];
			const option = parsed.data;
			if (
				option.currency !== currency ||
				!priced ||
				option.from_price_id !== priced.price_id ||
				(scheduled
					? option.apply_at !== "period_end"
					: option.quantity !== priced.quantity ||
						option.period_end !== subscription.current_period_end) ||
				option.period_end < 0 ||
				option.period_end > 8_640_000_000_000 ||
				option.quantity < 1 ||
				option.unit_amount < 0 ||
				!Number.isSafeInteger(option.unit_amount * option.quantity)
			)
				return [];
			if (!scheduled)
				changes.set(option.price_id, changeRequestSchema.parse(option));
			const renewal = subscription.current_period_end;
			const dueAtRenewal =
				scheduled && renewal != null && option.period_end <= renewal;
			return [
				{
					priceId: option.price_id,
					name: option.product_name,
					amount: format.money(
						option.unit_amount * option.quantity,
						option.currency,
					),
					kind: option.kind,
					...(scheduled && {
						appliesAtNextCharge: dueAtRenewal,
					}),
					effectiveOn:
						option.apply_at === "period_end"
							? format.date(dueAtRenewal ? renewal : option.period_end)
							: null,
				},
			];
		}
		if (subscription.scheduled_plan) {
			mapped.scheduledPlan = mapPlan(subscription.scheduled_plan, true)[0];
		} else if (Array.isArray(subscription.plan_changes) && !cancelAtPeriodEnd) {
			mapped.planChanges = subscription.plan_changes.flatMap((option) =>
				mapPlan(option, false),
			);
		}
		if (currency) mapped.currency = currency;
		if (subscription.current_period_end !== undefined) {
			mapped.renewsOn = format.date(subscription.current_period_end);
			if (!cancelAtPeriodEnd) mapped.nextChargeOn = mapped.renewsOn;
		}
		if (status === "trialing" && subscription.trial_end != null) {
			mapped.trialEndsOn = format.date(subscription.trial_end);
		}
		return mapped;
	}
	return undefined;
}

function mapUsage(
	raw: readonly WireMeterUsage[],
	format: Formatters,
): UsageMeter[] | undefined {
	const seen = new Set<string>();
	const meters = raw.flatMap((entry) => {
		if (
			!entry.meter_id ||
			!entry.meter_name ||
			entry.measured_usage === undefined
		) {
			return [];
		}
		const id = seen.has(entry.meter_id)
			? `${entry.meter_id}_${entry.subscription_id ?? seen.size}`
			: entry.meter_id;
		seen.add(entry.meter_id);
		const meter: UsageMeter = {
			id,
			name: entry.meter_name,
			used: entry.measured_usage,
			unit: "",
		};
		if (entry.available_credits !== undefined)
			meter.availableCredits = entry.available_credits;
		if (entry.billable_usage !== undefined)
			meter.billableUsage = entry.billable_usage;
		if (entry.period_end !== undefined) {
			meter.resetsOn = format.date(entry.period_end);
		}
		return [meter];
	});
	return meters.length > 0 ? meters : undefined;
}

/** Loads a customer portal session from the public portal API and runs the customer's billing actions against it. */
export function createCustomerPortalClient({
	apiURL,
	token,
	fetch: fetchFn = globalThis.fetch.bind(globalThis),
	popups,
	locales,
	timeZone,
}: CreateCustomerPortalClientInput): CustomerPortalClient {
	const prefix = `${apiURL.replace(/\/+$/, "")}/customer_portal/${encodeURIComponent(token)}`;
	const format = createFormatters(locales, timeZone);
	const changes = new Map<string, ChangeRequest>();
	const listeners = new Set<() => void>();
	const controller = new AbortController();
	let snapshot: CustomerPortalClientSnapshot = {
		status: "loading",
		data: null,
		pending: null,
		actionError: null,
		methodConfirmation: null,
	};
	let loadSequence = 0;
	let methodWatch = 0;
	let methodTimer: ReturnType<typeof setTimeout> | undefined;

	const update = (next: Partial<CustomerPortalClientSnapshot>) => {
		if (controller.signal.aborted) return;
		snapshot = { ...snapshot, ...next };
		for (const listener of listeners) listener();
	};

	const request = async (
		path: string,
		method: "GET" | "POST" = "GET",
		body?: WirePaymentMethodCreate | ChangeRequest,
	): Promise<Response> => {
		const response = await fetchFn(`${prefix}${path}`, {
			method,
			credentials: "omit",
			headers:
				method === "POST"
					? { Accept: "application/json", "Content-Type": "application/json" }
					: { Accept: "application/json" },
			body: method === "POST" ? JSON.stringify(body ?? {}) : null,
			signal: controller.signal,
		});
		if (!response.ok) throw new PortalHttpError(response.status);
		return response;
	};

	const list = async <Item>(path: string): Promise<Item[]> => {
		// SAFETY: portal list routes answer { object: "list", data }; every mapper checks the fields it reads.
		const body = (await (await request(path)).json()) as WireList<Item>;
		return Array.isArray(body?.data) ? body.data : [];
	};

	const load = async (): Promise<void> => {
		if (controller.signal.aborted) return;
		const sequence = ++loadSequence;
		try {
			const [summaryResponse, invoices, subscriptions, methods, usage] =
				await Promise.all([
					request(""),
					list<WireInvoice>(`/invoices?limit=${PORTAL_INVOICE_LIMIT}`),
					list<WireSubscription>("/subscriptions"),
					list<WirePaymentMethod>("/payment_methods"),
					list<WireMeterUsage>("/usage"),
				]);
			// SAFETY: GET /customer_portal/:token answers the portal summary; mapCustomer and mapBalances check each field.
			const summary = (await summaryResponse.json()) as WireSummary | null;
			if (sequence !== loadSequence) return;
			const data: CustomerPortalData = {
				customer: mapCustomer(summary?.customer),
				merchantName: summary?.merchant?.name || null,
				paymentMethods: mapPaymentMethods(methods),
				invoices: mapInvoices(invoices, format, Date.now() / 1000),
				balances: mapBalances(summary?.balances),
			};
			if (summary?.phone_confirmation !== undefined) {
				const { data: quote } = phoneConfirmation.safeParse(
					summary.phone_confirmation,
				);
				data.phoneConfirmation = quote
					? {
							label:
								DEFAULT_NETWORKS.find(({ id }) => id === quote.network)
									?.label ?? quote.label,
							amount: format.money(quote.amount, quote.currency),
						}
					: null;
			}
			changes.clear();
			const subscription = mapSubscription(subscriptions, format, changes);
			if (subscription) data.subscription = subscription;
			const meters = mapUsage(usage, format);
			if (meters) data.usage = meters;
			update({ status: "ready", data });
		} catch (error) {
			if (sequence !== loadSequence || isAbortError(error)) return;
			if (error instanceof Error && isExpiredError(error)) {
				update({ status: "expired", data: null });
			} else {
				update({ status: "error" });
			}
		}
	};

	const runAction = async (
		action: CustomerPortalAction,
		id: string,
		path: string,
		body?: WirePaymentMethodCreate | ChangeRequest,
	): Promise<Response | null> => {
		if (controller.signal.aborted) return null;
		update({ pending: { action, id }, actionError: null });
		try {
			const response = await request(path, "POST", body);
			return controller.signal.aborted ? null : response;
		} catch (error) {
			if (isAbortError(error)) return null;
			if (error instanceof Error && isExpiredError(error)) {
				update({ status: "expired", data: null, pending: null });
			} else {
				update({
					pending: null,
					actionError: CUSTOMER_PORTAL_ACTION_ERRORS[action],
				});
			}
			throw error;
		}
	};

	const mutate = async (
		action: CustomerPortalAction,
		id: string,
		path: string,
	): Promise<void> => {
		if (snapshot.pending) return;
		const response = await runAction(action, id, path).catch(() => null);
		if (!response) return;
		await load();
		update({ pending: null });
	};

	const stopMethodWatch = () => {
		methodWatch += 1;
		clearTimeout(methodTimer);
		methodTimer = undefined;
	};

	const watchForNewMethod = (known: ReadonlySet<string>, phone: string) => {
		if (controller.signal.aborted) return;
		const watch = methodWatch;
		const deadline = Date.now() + METHOD_APPROVAL_WINDOW_MS;
		const schedule = () => {
			methodTimer = setTimeout(() => {
				methodTimer = undefined;
				void check();
			}, METHOD_POLL_MS);
		};
		const check = async () => {
			let methods: WirePaymentMethod[] = [];
			try {
				methods = await list<WirePaymentMethod>("/payment_methods");
			} catch (error) {
				if (watch !== methodWatch || isAbortError(error)) return;
				if (error instanceof Error && isExpiredError(error)) {
					update({ status: "expired", data: null, methodConfirmation: null });
					return;
				}
			}
			if (watch !== methodWatch) return;
			if (methods.some((method) => method.id && !known.has(method.id))) {
				await load();
				if (watch === methodWatch) update({ methodConfirmation: null });
				return;
			}
			if (Date.now() < deadline) {
				schedule();
			} else if (snapshot.methodConfirmation) {
				update({ methodConfirmation: { status: "not_approved", phone } });
			}
		};
		schedule();
	};

	void load();

	return {
		getSnapshot: () => snapshot,
		subscribe(listener) {
			if (controller.signal.aborted) return () => {};
			listeners.add(listener);
			return () => {
				listeners.delete(listener);
			};
		},
		refresh: load,
		invoicePdfUrl: (invoiceId) =>
			`${prefix}/invoices/${encodeURIComponent(invoiceId)}/pdf`,
		async invoiceCheckout(invoiceId) {
			if (snapshot.pending) {
				throw new Error("Another portal action is still running.");
			}
			const response = await runAction(
				"pay",
				invoiceId,
				`/invoices/${encodeURIComponent(invoiceId)}/pay`,
			);
			if (!response) throw new Error("The portal client was destroyed.");
			// SAFETY: POST /invoices/:id/pay answers the invoice pay token; token is checked below.
			const body = (await response.json().catch(() => null)) as WirePayResponse;
			if (controller.signal.aborted)
				throw new Error("The portal client was destroyed.");
			if (!body?.token) {
				update({
					pending: null,
					actionError: CUSTOMER_PORTAL_ACTION_ERRORS.pay,
				});
				throw new Error("The pay route returned no token.");
			}
			update({ pending: null });
			if (controller.signal.aborted)
				throw new Error("The portal client was destroyed.");
			const checkout = createCheckoutClient({
				apiURL,
				token: body.token,
				kind: "pay",
				popups,
				fetch: fetchFn,
			});
			const unsubscribe = checkout.subscribe(() => {
				const { attempt, options } = checkout.getSnapshot();
				if (attempt?.stage !== "succeeded" && options.reason !== "complete")
					return;
				unsubscribe();
				if (!controller.signal.aborted) void load();
			});
			return checkout;
		},
		async changePlan(subscriptionId, priceId) {
			if (snapshot.pending) return;
			const request = changes.get(priceId);
			if (!request || snapshot.data?.subscription?.id !== subscriptionId) {
				update({ actionError: CUSTOMER_PORTAL_ACTION_ERRORS.change_plan });
				return;
			}
			const response = await runAction(
				"change_plan",
				subscriptionId,
				`/subscriptions/${encodeURIComponent(subscriptionId)}/change_plan`,
				request,
			).catch(() => null);
			if (!response) return;
			changes.clear();
			await load();
			update({ pending: null });
		},
		cancelSubscription: (subscriptionId) =>
			mutate(
				"cancel",
				subscriptionId,
				`/subscriptions/${encodeURIComponent(subscriptionId)}/cancel`,
			),
		resumeSubscription: (subscriptionId) =>
			mutate(
				"resume",
				subscriptionId,
				`/subscriptions/${encodeURIComponent(subscriptionId)}/resume`,
			),
		makeDefaultPaymentMethod: (paymentMethodId) =>
			mutate(
				"make_default",
				paymentMethodId,
				`/payment_methods/${encodeURIComponent(paymentMethodId)}/default`,
			),
		async addPaymentMethod(phoneNumber) {
			if (snapshot.pending) return;
			stopMethodWatch();
			const known = new Set<string>(
				snapshot.data?.paymentMethods.map((method) => method.id),
			);
			update({ methodConfirmation: null });
			const response = await runAction(
				"add_method",
				phoneNumber,
				"/payment_methods",
				{ phone_number: phoneNumber },
			).catch(() => null);
			if (!response) return;
			if (response.status !== 202) {
				await load();
				update({ pending: null });
				return;
			}
			// SAFETY: a 202 from POST /payment_methods answers payment_method_confirmation; each field is checked below.
			const body = (await response
				.json()
				.catch(() => null)) as WireMethodConfirmation;
			const phone = body?.phone_number ?? maskPhone(phoneNumber);
			const amount =
				body?.amount !== undefined && body.currency
					? format.money(body.amount, body.currency)
					: null;
			update({
				pending: null,
				methodConfirmation: { status: "awaiting_approval", phone, amount },
			});
			watchForNewMethod(known, phone);
		},
		dismissMethodConfirmation() {
			update({ methodConfirmation: null });
		},
		destroy() {
			if (controller.signal.aborted) return;
			stopMethodWatch();
			loadSequence++;
			changes.clear();
			controller.abort();
			listeners.clear();
		},
	};
}
