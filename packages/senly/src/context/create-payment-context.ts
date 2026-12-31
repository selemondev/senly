import { ApiError, SecretInOptionsError, SenlyError } from "@senly/errors";
import { EventsEnum } from "@senly/shared";
import { getEnvVar } from "@senly/std-env";
import defu from "defu";

import { enqueueWebhookDeliveriesForEvent } from "@/core/api/utils/dispatch-webhooks";
import {
	queueAfterTransactionHook,
	runWithTransaction,
} from "@/core/context/transaction";
import { createInternalAdapter } from "@/core/db/adapters/internal-adapter";
import type {
	EventDataFor,
	EventType as CoreEventTypeArg,
} from "@/core/db/adapters/internal/adapter-event-types";
import { getTables } from "@/core/db/get-tables";
import { resolveDiscountStacking } from "@/core/discounts/stack";
import { invoiceEmailReader } from "@/core/emails/delivery";
import { enqueueInvoicePaidEmail } from "@/core/invoices/paid-email";
import {
	getVatBasis,
	lineTaxCalculator,
	resolveVatBasis,
} from "@/core/ledger/tax-allocation";
import {
	prepareConfiguredRefund,
	readRefundChannels,
} from "@/core/payments/configured-refund";
import {
	pluginsHandleEvent,
	queuePluginLifecycleHookForEvent,
} from "@/core/plugins/lifecycle";

import { RATE_LIMIT_CATEGORIES } from "../api/middlewares/rate-limit";
import { ProviderRegistry } from "../payments/provider-registry";
import {
	isDevelopmentEnvironment,
	providerEnvironment,
	readNetworkDirectory,
} from "../providers/load";
import { createRuntimeEvents } from "../runtime/events";
import { logStartupWarning } from "../runtime/instance";
import { isIntakeRun } from "../runtime/intake";
import { createServiceAppLogger } from "../runtime/logging";
import { cancellationSms } from "../sms/billing";
import { resolveFinalizationGraceMs } from "../subscriptions/finalization-grace";
import { resolveDunningConfig } from "../subscriptions/retry-policy";
import type { PaymentContext } from "../types/context";
import type { DBAdapter } from "../types/db/adapter";
import type { RateLimitOptions, SenlyOptions } from "../types/init";
import { clientIpSourceProblem } from "../utils/request-ip";
import { baseURLFromEnvironment, getBaseURL } from "../utils/url";
import { assertSupportedApiVersion } from "../utils/version";
import { assertWebhookEventTypes } from "../utils/webhook-event-types";

const isLoopbackHost = (value: string): boolean => {
	return (
		/^localhost(?::[0-9]{1,5})?$/i.test(value) ||
		/^127(?:\.\d{1,3}){3}(?::[0-9]{1,5})?$/.test(value) ||
		/^\[::1\](?::[0-9]{1,5})?$/i.test(value) ||
		/^::1(?::[0-9]{1,5})?$/i.test(value)
	);
};

const normalizeTrustedIpHeaders = (
	headers?: string[],
): string[] | undefined => {
	if (!headers) {
		return undefined;
	}

	const normalizedHeaders = headers.map((header) =>
		header.trim().toLowerCase(),
	);

	for (const header of normalizedHeaders) {
		if (!header) {
			throw new SenlyError(
				"Invalid trustedIpHeaders value. Header names must be non-empty.",
			);
		}

		if (!/^[a-z0-9-]+$/.test(header)) {
			throw new SenlyError(
				`Invalid trustedIpHeaders value: '${header}'. Expected a valid header name.`,
			);
		}
	}

	return normalizedHeaders;
};

const validateRateLimitOptions = (rateLimit?: RateLimitOptions) => {
	for (const [category, limit] of Object.entries(rateLimit?.limits ?? {})) {
		if (!RATE_LIMIT_CATEGORIES.has(category)) {
			throw new SenlyError(
				`Unknown rateLimit.limits category '${category}'. Expected one of: ${[...RATE_LIMIT_CATEGORIES].join(", ")}.`,
			);
		}

		for (const field of ["maxRequests", "windowSeconds"] as const) {
			const value = limit?.[field];
			if (value === undefined || !Number.isInteger(value) || value <= 0) {
				throw new SenlyError(
					`Invalid rateLimit.limits.${category}.${field} value: '${value}'. Expected a positive integer.`,
				);
			}
		}
	}

	for (const [field, value] of Object.entries(
		rateLimit?.promotionCodeFailures ?? {},
	)) {
		if (field !== "perClient" && field !== "perPaymentLink") {
			throw new SenlyError(
				`Unknown rateLimit.promotionCodeFailures field '${field}'. Expected perClient or perPaymentLink.`,
			);
		}
		if (value !== undefined && !(Number.isInteger(value) && value > 0)) {
			throw new SenlyError(
				`Invalid rateLimit.promotionCodeFailures.${field} value: '${value}'. Expected a positive integer.`,
			);
		}
	}
};

const validatePluginHookTimeout = (timeoutMs?: number) => {
	if (timeoutMs === undefined) return;
	if (!Number.isInteger(timeoutMs) || timeoutMs <= 0) {
		throw new SenlyError(
			`Invalid pluginHookTimeoutMs value: '${timeoutMs}'. Expected a positive integer.`,
		);
	}
};

const validateTrustedOrigin = (origin: string) => {
	const allowDevelopmentOrigin = isDevelopmentEnvironment(
		providerEnvironment(),
	);

	if (origin.includes("://")) {
		const protocolSeparatorIndex = origin.indexOf("://");
		const protocol = origin.slice(0, protocolSeparatorIndex);
		const remainder = origin.slice(protocolSeparatorIndex + 3);

		if (
			protocol !== "https" &&
			!(allowDevelopmentOrigin && protocol === "http")
		) {
			throw new SenlyError(
				`Invalid trustedOrigins value: '${origin}'. Expected an https origin pattern.`,
			);
		}

		if (!remainder || /[/?#]/.test(remainder)) {
			throw new SenlyError(
				`Invalid trustedOrigins value: '${origin}'. Paths, queries, and fragments are not allowed.`,
			);
		}

		if (!allowDevelopmentOrigin && isLoopbackHost(remainder)) {
			throw new SenlyError(
				`Invalid trustedOrigins value: '${origin}'. Local origins are not allowed.`,
			);
		}

		return;
	}

	if (!allowDevelopmentOrigin && isLoopbackHost(origin)) {
		throw new SenlyError(
			`Invalid trustedOrigins value: '${origin}'. Local origins are not allowed.`,
		);
	}

	if (!/^[a-z0-9*.-]+(?::[0-9]{1,5})?$/i.test(origin)) {
		throw new SenlyError(
			`Invalid trustedOrigins value: '${origin}'. Expected an origin or host pattern.`,
		);
	}
};

const normalizeTrustedOrigins = (origins?: string[]): string[] | undefined => {
	if (!origins) {
		return undefined;
	}

	const normalizedOrigins = origins.map((origin) => origin.trim());

	for (const origin of normalizedOrigins) {
		if (!origin) {
			throw new SenlyError(
				"Invalid trustedOrigins value. Origins must be non-empty.",
			);
		}

		validateTrustedOrigin(origin);
	}

	return normalizedOrigins;
};

const getKnownEventTypes = (
	pluginEvents: PaymentContext["pluginEvents"],
): Set<string> => {
	const known = new Set<string>(Object.values(EventsEnum));

	for (const declaredEvents of Object.values(pluginEvents)) {
		for (const definition of Object.values(declaredEvents)) {
			known.add(definition.name);
		}
	}

	return known;
};

const assertKnownEventType = (
	pluginEvents: PaymentContext["pluginEvents"],
	eventType: string,
	param: string,
) => {
	if (!getKnownEventTypes(pluginEvents).has(eventType)) {
		throw new ApiError(
			`Invalid event type '${eventType}'`,
			"INVALID_EVENT_TYPE",
			422,
			{ param },
		);
	}
};

export const createPaymentContext = async <Options extends SenlyOptions>(
	adapter: DBAdapter<Options>,
	options: Options,
): Promise<PaymentContext<Options>> => {
	if (!options.database) {
		// SAFETY: `defu(options)` with a single argument returns a shallowly merged clone of `options` preserving `Options`.
		options = defu(options) as Options;
	}
	const baseURL = getBaseURL(
		options.baseURL || baseURLFromEnvironment(providerEnvironment()),
		options.basePath,
		undefined,
		false,
	);

	if ("secret" in options) {
		throw new SecretInOptionsError({
			path: "secret",
			reason: "secret_name",
			env: "SENLY_SECRET",
		});
	}
	const version = assertSupportedApiVersion(options.version);
	const secret = getEnvVar("SENLY_SECRET");
	options = {
		...options,
		version,
		baseURL: baseURL ? new URL(baseURL).origin : "",
		basePath: options.basePath || "/api/billing",
		trustedIpHeaders: normalizeTrustedIpHeaders(options.trustedIpHeaders),
		trustedOrigins: normalizeTrustedOrigins(options.trustedOrigins),
	};
	validateRateLimitOptions(options.rateLimit);
	validatePluginHookTimeout(options.pluginHookTimeoutMs);

	const tables = getTables();
	const appLogger = createServiceAppLogger(options);

	if (!baseURL) {
		logStartupWarning(
			appLogger,
			"Base URL could not be determined. Set a valid base URL using the baseURL config option or the SENLY_URL environment variable. Without this, callbacks and webhooks will not work.",
			{
				domain: "runtime",
				action: "base_url.missing",
				outcome: "degraded",
			},
		);
	}

	if (clientIpSourceProblem(options) !== null) {
		logStartupWarning(
			appLogger,
			"Rate limits cannot tell HTTP callers apart: no trustedIpHeaders are configured and trustSocketAddress is off, so every caller shares one bucket per category. Set trustedIpHeaders to the header your proxy writes the client IP to, or set trustSocketAddress when the server is reached without a proxy.",
			{
				domain: "runtime",
				action: "rate_limit.shared_bucket",
				outcome: "degraded",
			},
		);
	}

	if (options.rateLimit?.enabled !== false && !options.redis.release) {
		logStartupWarning(
			appLogger,
			"The Redis client has no release(key, member) method: a promotion code that applies still counts toward the failed-attempt limits per client IP and per payment link. Add release to the client, or use ioRedisAdapter or upstashAdapter from @senly/redis.",
			{
				domain: "runtime",
				action: "rate_limit.release_missing",
				outcome: "degraded",
			},
		);
	}

	const resolvedVatBasis = isIntakeRun()
		? getVatBasis(options)
		: await resolveVatBasis(adapter, options);

	// SAFETY: `Options extends SenlyOptions` only narrows `createSchema(options)`, which `createInternalAdapter` and transactions do not invoke.
	const baseAdapter = adapter as DBAdapter;
	const rawInternalAdapter = createInternalAdapter(baseAdapter, {
		apiVersion: version,
		invoiceNumberPrefix: options.invoices?.numberPrefix,
		allowSharedMeterSubscriptions:
			options.metering?.allowSharedMeterSubscriptions === true,
		defaultBillingTimeZone: options.billingTimeZone,
		finalizationGraceMs: resolveFinalizationGraceMs(options.metering),
		calculateLineTax: lineTaxCalculator(options),
		instanceSecret: secret,
		discountStacking: resolveDiscountStacking(options),
		runningPaymentMode: () => ctx.paymentRegistry.activation?.mode ?? "none",
		amountRules: (currency) =>
			ctx.paymentRegistry.router().amountRules(currency),
		amountRulesForProvider: (provider, currency) =>
			ctx.paymentRegistry.router().amountRulesForProvider(provider, currency),
		runningNetworkAccount: (provider, network) =>
			ctx.paymentRegistry.networkAccount(provider, network),
		promptTiming: (provider, testClockId) =>
			ctx.paymentRegistry.timing(provider, testClockId),
		vatBasis: resolvedVatBasis,
		paymentErrorRegistry: () => ctx.paymentRegistry,
		paymentRegistry: () => ctx.paymentRegistry,
		prepareRefund: (input) => prepareConfiguredRefund(widenContext(ctx), input),
		onInternalEventCreated: async (created) => {
			await queuePluginLifecycleHookForEvent(
				ctx.plugins,
				rawInternalAdapter,
				created,
			);
			await queueAfterTransactionHook(async () => {
				if (!ctx.internalQueues) return;
				await enqueueWebhookDeliveriesForEvent(created, ctx).catch((error) => {
					ctx.logger.warn(
						"Could not enqueue webhook deliveries for lifecycle event",
						{
							event: { id: created.id, type: created.type },
							error,
						},
					);
				});
			});
		},
	});

	const ctx: PaymentContext<Options> = {
		paymentRegistry: new ProviderRegistry(),
		emailDeliveries: invoiceEmailReader(options),
		readRefundChannels: (ids) => readRefundChannels(widenContext(ctx), ids),
		networkDirectory: readNetworkDirectory(),
		x402Facilitator: null,
		appName: options.appName || "Senly",
		baseURL: baseURL || "",
		tunnelURL: "",
		version,
		options,
		vatBasis: resolvedVatBasis,
		dunning: resolveDunningConfig(options.dunning),
		secret: secret!,
		tables,
		logger: appLogger,
		storage: options.storage,
		runtimeEvents: createRuntimeEvents(),
		adapter,
		internalAdapter: {
			...rawInternalAdapter,
			createEvent: async <T extends CoreEventTypeArg>(event: {
				type: T;
				data: EventDataFor<T>;
				object_type?: string;
				object_id?: string;
				api_version: string;
				idempotency_key?: string;
				request_id?: string;
			}) => {
				assertKnownEventType(ctx.pluginEvents, event.type, "type");
				const write = async () => {
					const created = await rawInternalAdapter.createEvent(event);
					await queuePluginLifecycleHookForEvent(
						ctx.plugins,
						rawInternalAdapter,
						created,
					);
					const paidInvoiceId =
						created.type === EventsEnum.INVOICE_PAID ? created.object_id : null;
					if (paidInvoiceId) {
						await queueAfterTransactionHook(() =>
							enqueueInvoicePaidEmail(ctx, paidInvoiceId).catch((error) => {
								ctx.logger.warn("Could not queue the invoice paid email", {
									invoice: { invoiceId: paidInvoiceId },
									error,
								});
							}),
						);
					}
					if (
						ctx.options.smsWriters &&
						(created.type === EventsEnum.SUBSCRIPTION_CANCELED ||
							created.type === EventsEnum.SUBSCRIPTION_UPDATED)
					) {
						await queueAfterTransactionHook(async () => {
							await cancellationSms(ctx, created);
						});
					}
					return created;
				};
				const hooked = pluginsHandleEvent(ctx.plugins, {
					type: event.type,
					object_id: event.object_id ?? null,
				});
				return hooked ? runWithTransaction(baseAdapter, write) : write();
			},
			createWebhookEndpoint: async (endpoint) => {
				assertWebhookEventTypes(ctx.pluginEvents, endpoint.enabled_events);
				return rawInternalAdapter.createWebhookEndpoint(endpoint);
			},
			updateWebhookEndpoint: async (endpointId, data) => {
				if (data.enabled_events) {
					assertWebhookEventTypes(ctx.pluginEvents, data.enabled_events);
				}

				return rawInternalAdapter.updateWebhookEndpoint(endpointId, data);
			},
			findWebhookEndpointsForEvent: async (eventType) => {
				assertKnownEventType(ctx.pluginEvents, eventType, "event_type");
				return rawInternalAdapter.findWebhookEndpointsForEvent(eventType);
			},
		},
		plugins: [],
		pluginNamespaces: {},
		pluginApiNamespaces: {},
		pluginServerNamespaces: {},
		pluginSchemas: {},
		pluginEvents: {},
		pluginEndpoints: {
			register() {
				throw new SenlyError("Plugin endpoints are not initialized yet.");
			},
			get() {
				return null;
			},
			require() {
				throw new SenlyError("Plugin endpoints are not initialized yet.");
			},
			has() {
				return false;
			},
		},
	};

	return ctx;
};

type RuntimePaymentContext<Options extends SenlyOptions> = Omit<
	PaymentContext<Options>,
	"adapter"
> & { adapter: DBAdapter };

export const widenContext = <Options extends SenlyOptions>(
	ctx: PaymentContext<Options>,
): PaymentContext => {
	// SAFETY: `Options extends SenlyOptions` only narrows `options` and `adapter.createSchema(options)`, which runtime helpers do not invoke with widened options.
	return ctx as RuntimePaymentContext<Options>;
};
