import { isCurrency } from "@senly/shared";

import { createDispatcher } from "./callbacks/dispatch";
import {
	validateProviderKey,
	providerCallbackRoutes,
} from "./callbacks/routes";
import type { ProviderMode } from "./contract";
import { indexOptions } from "./options";
import type { Registration } from "./payments/binding";
import { digest } from "./payments/binding";
import { createMaintenance } from "./payments/maintenance";
import { createObservations } from "./payments/observations";
import { createPayments } from "./payments/plans";
import type { ConnectedProvider, PaymentProvider } from "./provider";
import { isText } from "./validation";

export interface ProviderRegistryOptions {
	readonly providers: Readonly<Record<string, PaymentProvider>>;
	readonly retired?: Readonly<Record<string, PaymentProvider>>;
	readonly mode: ProviderMode;
	readonly baseURL: string;
	readonly merchant?: string;
	readonly testClock?: string | null;
}

export function callbackBase({
	mode,
	baseURL,
	merchant = "default",
	testClock = null,
}: Pick<
	ProviderRegistryOptions,
	"mode" | "baseURL" | "merchant" | "testClock"
>): string {
	if (mode !== "test" && mode !== "live")
		throw new TypeError("Expected test or live mode.");
	if (
		!isText(merchant) ||
		(testClock !== null && (mode !== "test" || !isText(testClock)))
	)
		throw new TypeError("Invalid payment registry scope.");
	return merchant === "default" && testClock === null && mode === "live"
		? baseURL
		: baseURL.replace(/\/$/, "") +
				"/scopes/" +
				digest(merchant, mode, testClock);
}

function registrationsFor(
	providers: ProviderRegistryOptions["providers"],
	retired: ProviderRegistryOptions["retired"] = {},
) {
	const registrations = [
		...Object.entries(providers),
		...Object.entries(retired),
	];
	for (const [key, definition] of registrations) {
		validateProviderKey(key);
		if (Object.hasOwn(providers, key) && Object.hasOwn(retired, key))
			throw new TypeError("Duplicate provider registration: " + key);
		validateProviderKey(definition.id);
	}
	const indexed = indexOptions(
		Object.entries(providers).map(([key, { name, methods, checkout }]) => ({
			name,
			provider: { key, methods, checkout },
		})),
	);
	return { registrations, indexed };
}

/** Lists callback addresses without connecting providers or reading credentials. */
export function inspectProviderCallbacks(options: ProviderRegistryOptions) {
	const base = callbackBase(options);
	const httpsRequired = new Set<string>();
	const { registrations } = registrationsFor(
		options.providers,
		options.retired,
	);
	const callbacks = registrations.flatMap(([registration, provider]) => {
		if (!options.baseURL) return [];
		const routes = providerCallbackRoutes(
			provider.callbacks,
			base,
			registration,
			options.mode,
			provider.requiresHttps,
		);
		if (!routes) {
			httpsRequired.add(registration);
			return [];
		}
		const enabled = provider.inspect().enabledCallbacks;
		return Object.entries(provider.callbacks)
			.filter(([name]) => !enabled || enabled.includes(name))
			.map(([name, { method }]) => ({
				registration,
				name,
				method,
				url: routes.url(name),
			}));
	});
	return { callbacks, httpsRequired };
}

export async function createProviderRegistry({
	providers,
	retired = {},
	mode,
	baseURL,
	merchant = "default",
	testClock = null,
}: ProviderRegistryOptions) {
	const url = callbackBase({ mode, baseURL, merchant, testClock });
	const entries = new Map<string, Registration>();
	const connections: ConnectedProvider[] = [];
	let closing: Promise<void> | undefined;
	function ensureOpen() {
		if (closing) throw new Error("Provider registry is closed.");
	}
	function shutdown() {
		closing ??= Promise.resolve().then(async () => {
			const results = await Promise.allSettled(
				connections.map(async (connection) => connection.shutdown?.()),
			);
			const errors = results.flatMap((result) =>
				result.status === "rejected" ? [result.reason] : [],
			);
			if (errors.length)
				throw new AggregateError(errors, "Provider shutdown failed.");
		});
		return closing;
	}
	const { registrations, indexed } = registrationsFor(providers, retired);
	let changedChannels = false;
	for (const [, definition] of registrations) {
		const { missing } = definition.inspect();
		if (missing.length)
			throw new Error(
				"Missing provider environment variables: " + missing.join(", "),
			);
	}
	try {
		for (const [key, definition] of registrations) {
			const provider = await definition.connect({ key, mode, baseURL: url });
			connections.push(provider);
			if (
				provider.methods !== definition.methods ||
				provider.checkout !== definition.checkout
			)
				changedChannels = true;
			const { account } = provider;
			if (
				provider.id !== definition.id ||
				provider.key !== key ||
				provider.mode !== mode ||
				!isText(account)
			)
				throw new TypeError(
					"Expected a matching provider identity and account for " + key + ".",
				);
			if (
				provider.payout &&
				(!provider.payoutCurrencies?.length ||
					!provider.payoutCurrencies.every(
						(value) => isText(value) && isCurrency(value),
					))
			)
				throw new TypeError(
					"A payout provider must specify its payout currencies.",
				);
			for (const [currency, rule] of Object.entries(
				provider.payoutRules ?? {},
			)) {
				if (
					!isCurrency(currency) ||
					!provider.payoutCurrencies?.includes(currency) ||
					!rule ||
					![rule.step, rule.min, rule.max].every(
						(limit) => Number.isSafeInteger(limit) && limit > 0,
					) ||
					rule.max < rule.min
				)
					throw new TypeError(
						"Expected valid payout limits for a supported currency.",
					);
			}
			for (const [operation, rule] of Object.entries(provider.funding ?? {})) {
				if (
					(operation !== "refund" && operation !== "payout") ||
					!provider[operation] ||
					!provider.maintenance?.balance ||
					!rule ||
					!isText(rule.name) ||
					rule.name.trim() !== rule.name ||
					!Number.isSafeInteger(rule.maxAgeMs) ||
					rule.maxAgeMs <= 0
				)
					throw new TypeError(
						"A funding rule requires an enabled operation, a balance source, an account name and a positive maximum age.",
					);
			}
			const balanceCallback = provider.maintenance?.balanceCallback;
			if (
				balanceCallback !== undefined &&
				(!isText(balanceCallback) ||
					!provider.maintenance?.balance ||
					!provider.callbacks.some(
						(route) => route.type === "event" && route.name === balanceCallback,
					))
			)
				throw new TypeError(
					"The balance callback must name an enabled event route for a balance request.",
				);
			if (
				provider.maintenance?.balance !== undefined &&
				(!(provider.maintenance.balance instanceof Function) ||
					!provider.callbacks.some((route) => route.type === "event"))
			) {
				throw new TypeError(
					"A balance request requires a callable balance operation and an event callback.",
				);
			}
			const source = Object.freeze({
				registration: key,
				providerId: provider.id,
				mode,
				account,
				merchant,
				testClock,
			});
			entries.set(key, {
				source,
				provider,
				name: definition.name,
				errorFor: definition.errorFor,
				active: Object.hasOwn(providers, key),
			});
		}
		const registered = [...entries.values()];
		const dispatch = createDispatcher(
			registered.map(({ source, provider }) => ({
				source,
				callbacks: provider.callbacks,
			})),
		);
		const operations = createMaintenance(entries, ensureOpen);
		const payments = createPayments(
			entries,
			ensureOpen,
			operations,
			changedChannels
				? indexOptions(registered.filter((entry) => entry.active))
				: indexed,
		);
		const observations = createObservations(entries, ensureOpen);
		return Object.freeze({
			payments,
			operations,
			observations,
			methods: Object.freeze(
				Object.fromEntries(
					registered.flatMap(({ active, source, provider }) =>
						active ? [[source.registration, provider.methods] as const] : [],
					),
				),
			),
			refundSteps: Object.freeze(
				Object.fromEntries(
					registered.flatMap(({ source, provider }) =>
						provider.refund
							? [
									[
										source.registration,
										Object.freeze({ ...provider.refund.amountStep }),
									] as const,
								]
							: [],
					),
				),
			),
			refundSources: Object.freeze(
				registered.flatMap(({ source, provider }) =>
					provider.refund ? [source] : [],
				),
			),
			payoutSources: Object.freeze(
				registered.flatMap(({ active, source, provider }) =>
					active && provider.payout && provider.payoutCurrencies
						? [
								Object.freeze({
									registration: source.registration,
									...(provider.splitPayout && {
										splitPayout: provider.splitPayout,
									}),
									...(provider.payoutRules && { rules: provider.payoutRules }),
									...(provider.normalizeRecipient && {
										normalizeRecipient: provider.normalizeRecipient,
									}),
									currencies: Object.freeze([...provider.payoutCurrencies]),
								}),
							]
						: [],
				),
			),
			balanceSources: Object.freeze(
				registered.flatMap((entry) =>
					entry.active && entry.provider.maintenance?.balance
						? [
								Object.freeze({
									...(entry.provider.maintenance.balanceCallback && {
										balanceCallback: entry.provider.maintenance.balanceCallback,
									}),
									...entry.source,
									...(entry.provider.funding && {
										funding: entry.provider.funding,
									}),
								}),
							]
						: [],
				),
			),
			sources: Object.freeze(registered.map((entry) => entry.source)),
			callbacks: Object.freeze(
				registered.flatMap(({ provider }) =>
					provider.callbacks.map(({ name, url, method, type, relay }) =>
						Object.freeze({
							registration: provider.key,
							relay,
							name,
							url,
							method,
							type,
						}),
					),
				),
			),
			dispatch(...args: Parameters<typeof dispatch>) {
				ensureOpen();
				return dispatch(...args);
			},
			shutdown,
		});
	} catch (error) {
		try {
			await shutdown();
		} catch (cleanup) {
			throw new AggregateError(
				[error, cleanup],
				"Provider registration failed.",
			);
		}
		throw error;
	}
}

export type ProviderRegistry = Awaited<
	ReturnType<typeof createProviderRegistry>
>;
export type Payments = ProviderRegistry["payments"];
