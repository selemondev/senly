import {
	API_ERROR_GUIDANCE,
	InvalidInstanceSecretError,
	SenlyError,
	TestClocksNotAllowedInProductionError,
} from "@senly/errors";
import { SENLY_BASE_ERROR_CODES } from "@senly/errors/base-error-codes";
import { buildSchema } from "@senly/schema/engine";
import {
	getEnvVar,
	isDevelopment,
	isProductionEnv,
	isStudioRun,
} from "@senly/std-env";
import { findWebhookSecretProblem } from "@senly/webhooks";

import { SENLY_TABLES_VERSION, senlyTables } from "@/core/db/schema";

import { getEndpoints, router, toCallError } from "../api";
import { REQUEST_ID_HEADER, requestIdFor } from "../api/middlewares/request-id";
import { runWithAdapter } from "../context";
import { realClock } from "../context/clock";
import { SCHEMA_CHECK_INTERVAL_MS } from "../context/schema-guard";
import {
	answerNotReady,
	answerUnlessServing,
	createReadinessProbe,
	isReadyRequest,
	isNotReadyReason,
	notServingError,
	schemaHoldReport,
	startOnceSchemaServes,
} from "../context/serving-gate";
import { validateDiscountStacking } from "../discounts/stack";
import { answerEmailWebhook } from "../emails/delivery";
import type { ApiErrorEnvelope } from "../errors";
import { configuredCallbacks } from "../payments/inbound/configured";
import { resolvePromptLimits } from "../payments/phone-prompt-limit";
import {
	createX402Protect,
	type X402ProtectOptions,
} from "../payments/x402/protect";
import { pluginIdToNamespace } from "../plugins/runtime";
import { pluginSchemasToSchemaPlugins } from "../plugins/schema-bridge";
import type {
	SenlyWrappedEndpoint,
	SenlyWrappedEndpointTree,
} from "../plugins/types";
import {
	captureProviders,
	type ConfiguredProviders,
} from "../providers/configured";
import {
	isDevelopmentEnvironment,
	readProviderEnvironment,
} from "../providers/load";
import { withProviderScope } from "../providers/scope";
import type { EnvSnapshot } from "../providers/types";
import { createRateLimiters } from "../redis/rate-limit";
import { resolveRetentionOptions } from "../retention";
import { logStartupWarning } from "../runtime/instance";
import { answerIntakeRequest } from "../runtime/intake";
import {
	createServiceAppLogger,
	initRuntimeLogging,
	registerInstanceSecrets,
} from "../runtime/logging";
import { devApiAccess } from "../security/instance-key";
import { isSmsCallback, validateSmsRegistration } from "../sms/sender";
import { resolveFinalizationGraceMs } from "../subscriptions/finalization-grace";
import { validateReminderLeadDays } from "../subscriptions/reminders";
import { resolveDunningConfig } from "../subscriptions/retry-policy";
import { canonicalTimeZone } from "../subscriptions/zoned-time";
import { waitForTestClockAdvance } from "../test-clocks/wait";
import { noopTracing, traceRequest } from "../tracing";
import type { PaymentContext } from "../types/context";
import type { DBAdapter } from "../types/db/adapter";
import type { SenlyOptions } from "../types/init";
import type {
	Payment,
	SenlyCallOptions,
	TestClockAdvanceAndWait,
} from "../types/payment";
import {
	clientIpSourceProblem,
	rememberSocketAddress,
} from "../utils/request-ip";
import { baseURLFromEnvironment, getBaseURL, getOrigin } from "../utils/url";
import { assertSupportedApiVersion } from "../utils/version";
import { validateMoneyOptions } from "./money-options";
import { guardSenlyOptions } from "./option-guard";
import { assessPerimeterExposure } from "./perimeter";

// STRUCTURAL: `getEndpoints` erases per-route types, so no single payload or result type exists here.
type WrappedEndpoint = {
	(data?: unknown, options?: SenlyCallOptions): Promise<unknown>;
	path?: string | undefined;
	options?:
		| {
				method?: string | undefined;
		  }
		| undefined;
};

interface EndpointLikeTree {
	[key: string]: EndpointLike;
}

type EndpointDefinition = {
	path: string;
	options?:
		| {
				method?: string | undefined;
		  }
		| undefined;
};

type EndpointLike = WrappedEndpoint | EndpointDefinition | EndpointLikeTree;

interface WrappedEndpointTree {
	[key: string]: WrappedEndpoint | WrappedEndpointTree;
}

type RuntimePaymentContext<Options extends SenlyOptions> = Omit<
	PaymentContext<Options>,
	"adapter"
> & { adapter: DBAdapter };

const widenContext = <Options extends SenlyOptions>(
	ctx: PaymentContext<Options>,
): PaymentContext => {
	// SAFETY: `Options extends SenlyOptions` only narrows `options` and `adapter.createSchema(options)`, which runtime consumers do not invoke with widened options.
	return ctx as RuntimePaymentContext<Options>;
};

const isStringProperty = (prop: string | symbol): prop is string =>
	Object.prototype.toString.call(prop) === "[object String]";

// STRUCTURAL: splits path parameters out of an opaque SDK call payload before forwarding it to the endpoint's own schema validator.
const splitPathParams = (names: string[], data: unknown) => {
	if (names.length === 0 || !(data instanceof Object)) {
		return { params: undefined, rest: data };
	}
	const paramEntries: [string, unknown][] = [];
	const restEntries: [string, unknown][] = [];
	for (const [key, value] of Object.entries(data)) {
		if (names.includes(key)) paramEntries.push([key, value]);
		else restEntries.push([key, value]);
	}
	return {
		params: Object.fromEntries(paramEntries),
		rest: Object.fromEntries(restEntries),
	};
};

const toSdkCall = (endpoint: WrappedEndpoint) => {
	const paramNames = (endpoint.path ?? "")
		.split("/")
		.flatMap((segment) => (segment.startsWith(":") ? [segment.slice(1)] : []));
	// STRUCTURAL: `data` is forwarded verbatim; the resolved endpoint owns the schema that parses it.
	return async (data?: unknown, options?: SenlyCallOptions) => {
		const { params, rest } = splitPathParams(paramNames, data);
		const method = endpoint.options?.method;
		try {
			if (method === "GET" || method === "DELETE") {
				return await endpoint({
					...(params && { params }),
					query: rest ?? {},
				});
			}
			return await endpoint({
				...(params && { params }),
				query: {},
				body: rest,
				headers: options?.idempotencyKey
					? { "idempotency-key": options.idempotencyKey }
					: {},
			});
		} catch (error) {
			throw toCallError(error);
		}
	};
};

const isEndpointLike = (
	value: EndpointLike,
): value is WrappedEndpoint | EndpointDefinition =>
	value instanceof Function || "path" in value;

const isEndpointTree = (value: EndpointLike): value is EndpointLikeTree =>
	!(value instanceof Function) && !("path" in value) && value instanceof Object;

const wrapEndpoints = (endpoints: EndpointLikeTree): WrappedEndpointTree => {
	const wrapped: WrappedEndpointTree = {};
	for (const [key, value] of Object.entries(endpoints)) {
		if (isEndpointLike(value)) {
			// SAFETY: a function or an object with `path` here is an endpoint built by createPaymentEndpoint.
			wrapped[key] = toSdkCall(value as WrappedEndpoint);
		} else if (isEndpointTree(value)) {
			wrapped[key] = wrapEndpoints(value);
		} else {
			wrapped[key] = value;
		}
	}
	return wrapped;
};

const getNestedValue = (
	input: SenlyWrappedEndpointTree | undefined,
	path: string[],
): SenlyWrappedEndpoint | SenlyWrappedEndpointTree | undefined => {
	let current: SenlyWrappedEndpoint | SenlyWrappedEndpointTree | undefined =
		input;

	for (const segment of path) {
		if (!current || current instanceof Function) {
			return undefined;
		}

		current = current[segment];
	}

	return current;
};

const createPluginNamespaceProxy = <Options extends SenlyOptions>(
	ctx: () => Promise<PaymentContext<Options>>,
	namespace: string,
	path: string[] = [],
): SenlyWrappedEndpoint => {
	// STRUCTURAL: the route is resolved by name from the plugin's namespace tree at call time.
	const callable = async (data?: unknown) => {
		const paymentContext = await ctx();
		const namespaceTree = paymentContext.pluginApiNamespaces[namespace];
		const route = getNestedValue(namespaceTree, path);

		if (!(route instanceof Function)) {
			if (!namespaceTree || Object.keys(namespaceTree).length === 0) {
				throw new SenlyError(
					`Plugin namespace '${namespace}' declares no rpc-scoped endpoints; '${namespace}.${path.join(".")}' is not callable from the SDK.`,
				);
			}

			throw new SenlyError(
				`Unknown plugin route '${namespace}.${path.join(".")}'.`,
			);
		}

		// SAFETY: plugin rpc routes come from toPaymentEndpoints, which keeps each endpoint's path and options.
		return toSdkCall(route as WrappedEndpoint)(data);
	};

	// SAFETY: the Proxy intercepts `apply` to invoke `callable` and `get` to return nested callable proxies matching `SenlyWrappedEndpoint`.
	return new Proxy(callable, {
		get(_target, prop) {
			if (prop === "then" || !isStringProperty(prop)) {
				return undefined;
			}

			return createPluginNamespaceProxy(ctx, namespace, [...path, prop]);
		},
		apply(_target, _thisArg, argArray) {
			return callable(argArray[0]);
		},
	}) as SenlyWrappedEndpoint;
};
const ADVANCE_DEFAULT_TIMEOUT_MS = 120_000;

const createAdvanceAndWait =
	<Options extends SenlyOptions>(
		senlyContext: Promise<PaymentContext<Options>>,
		advance: WrappedEndpoint,
	): TestClockAdvanceAndWait =>
	async (id, { timeoutMs = ADVANCE_DEFAULT_TIMEOUT_MS, ...target }) => {
		await advance({ id, ...target });
		const ctx = await senlyContext;
		return waitForTestClockAdvance(widenContext(ctx), id, timeoutMs);
	};

const isSchemaIntrospectionRun = (): boolean =>
	getEnvVar("SENLY_INTROSPECT") === "1";

const mayDeriveBaseURLFromRequest = (environment: EnvSnapshot): boolean =>
	isDevelopmentEnvironment(environment) || environment.NODE_ENV === "test";

const baseURLRequiredError = (environment: EnvSnapshot) =>
	new SenlyError(
		`Set baseURL in createSenly options or the SENLY_URL environment variable. Only NODE_ENV=development or NODE_ENV=test derives it from the request (NODE_ENV is "${environment.NODE_ENV ?? "unset"}").`,
	);

const MAX_REQUEST_BODY_BYTES = 1024 * 1024;
const BENEFIT_FILE_UPLOAD_PATH = /\/benefits\/[^/]+\/files$/;

const boundRequestBody = async (request: Request): Promise<Request | null> => {
	if (!request.body) return request;
	if (
		request.method === "POST" &&
		BENEFIT_FILE_UPLOAD_PATH.test(new URL(request.url).pathname) &&
		request.headers
			.get("content-type")
			?.toLowerCase()
			.startsWith("multipart/form-data")
	) {
		return request;
	}
	if (Number(request.headers.get("content-length")) > MAX_REQUEST_BODY_BYTES) {
		return null;
	}

	const reader = request.body.getReader();
	const chunks: Uint8Array[] = [];
	let size = 0;
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		size += value.byteLength;
		if (size > MAX_REQUEST_BODY_BYTES) {
			await reader.cancel();
			return null;
		}
		chunks.push(value);
	}
	return new Request(request.url, {
		method: request.method,
		headers: request.headers,
		body: Buffer.concat(chunks),
		signal: request.signal,
	});
};

export const initSenly = <Options extends SenlyOptions>(
	options: Options,
	initFn: (
		options: Options,
		providerEnvironment: EnvSnapshot,
		configured?: ConfiguredProviders,
	) => Promise<PaymentContext<Options>>,
): Payment<Options> => {
	if (options) guardSenlyOptions(options);
	assertSupportedApiVersion(options?.version);
	if (options.sms !== undefined) validateSmsRegistration(options.sms);
	const { timeoutMs, alertEmail, ed25519 } = options.webhooks ?? {};
	if (
		timeoutMs !== undefined &&
		(!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 30000)
	)
		throw new SenlyError(
			"webhooks.timeoutMs must be an integer from 1 to 30000",
		);
	if (
		alertEmail !== undefined &&
		(!options.email || !/^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/.test(alertEmail))
	)
		throw new SenlyError(
			"webhooks.alertEmail requires one email address and an email adapter",
		);
	if (
		ed25519 !== undefined &&
		(ed25519.type !== "private" ||
			ed25519.algorithm.name !== "Ed25519" ||
			!ed25519.usages.includes("sign"))
	)
		throw new SenlyError("webhooks.ed25519 requires an Ed25519 signing key");
	if (options.testClocks && !isDevelopment()) {
		throw new TestClocksNotAllowedInProductionError(
			getEnvVar("NODE_ENV") ?? "unset",
		);
	}
	if (
		options.billingTimeZone !== undefined &&
		canonicalTimeZone(options.billingTimeZone) === null
	) {
		throw new SenlyError(
			`billingTimeZone "${options.billingTimeZone}" is not an IANA time zone. Set it to a name such as Africa/Nairobi or Europe/London, or remove it to use Africa/Nairobi.`,
		);
	}

	const discountStackingProblem = validateDiscountStacking(options.discounts);
	if (discountStackingProblem) throw new SenlyError(discountStackingProblem);

	validateReminderLeadDays(options.subscriptions);
	resolveDunningConfig(options.dunning);
	resolvePromptLimits(options.promptLimits);
	resolveFinalizationGraceMs(options.metering);
	resolveRetentionOptions(options.retention);
	validateMoneyOptions(options);

	const loggingConfigured = isSchemaIntrospectionRun()
		? Promise.resolve()
		: initRuntimeLogging(options.appName || "Senly", options.logger);
	const logger = createServiceAppLogger(options, loggingConfigured);
	if (!options.database) {
		throw new SenlyError(
			"Database is required. Provide a database connection.",
		);
	}

	if (!options.redis) {
		throw new SenlyError("Redis is required. Please provide a Redis client!");
	}

	const environmentSecret = getEnvVar("SENLY_SECRET");
	if (!environmentSecret) {
		throw new SenlyError(
			"Instance secret is required. Set SENLY_SECRET in the environment.",
		);
	}

	const secretProblem = findWebhookSecretProblem(environmentSecret);
	if (secretProblem !== undefined) {
		throw new InvalidInstanceSecretError({ problem: secretProblem });
	}

	const configured = isSchemaIntrospectionRun()
		? undefined
		: captureProviders(options);
	const catalog = configured?.transfers.map((t) => t.catalog()) ?? [];
	const providerEnvironment = readProviderEnvironment(catalog);
	registerInstanceSecrets(environmentSecret, providerEnvironment, catalog);
	if (!isSchemaIntrospectionRun() && !(isStudioRun() && !isProductionEnv())) {
		if (
			!mayDeriveBaseURLFromRequest(providerEnvironment) &&
			!getBaseURL(
				options.baseURL || baseURLFromEnvironment(providerEnvironment),
				options.basePath,
				undefined,
				false,
			)
		) {
			throw baseURLRequiredError(providerEnvironment);
		}

		const clientIpProblem = isProductionEnv()
			? clientIpSourceProblem(options)
			: null;
		if (clientIpProblem) throw new SenlyError(clientIpProblem);

		const configuredOrigins = [
			...(options.baseURL ? [getOrigin(options.baseURL)] : []),
			...(options.trustedOrigins ?? []),
		].filter((origin): origin is string => Boolean(origin));
		const perimeter = assessPerimeterExposure(
			configuredOrigins,
			isProductionEnv(),
		);
		if (perimeter.warn && perimeter.message) {
			logStartupWarning(logger, perimeter.message, {
				action: "security.perimeter.unprotected",
				outcome: "degraded",
			});
		}
	}

	const $schema = buildSchema({
		schemaVersion: SENLY_TABLES_VERSION,
		tables: senlyTables,
		plugins: pluginSchemasToSchemaPlugins(options.plugins ?? []),
	});

	const started = isSchemaIntrospectionRun()
		? null
		: startOnceSchemaServes(
				() =>
					loggingConfigured.then(() =>
						initFn(options, providerEnvironment, configured),
					),
				SCHEMA_CHECK_INTERVAL_MS,
				schemaHoldReport(logger),
			);
	const senlyContext: Promise<PaymentContext<Options>> =
		started?.context ?? new Promise<never>(() => {});
	senlyContext.catch(() => undefined);
	const servingContext = () =>
		started ? started.contextUnlessRefused() : senlyContext;
	const readiness = createReadinessProbe(servingContext);
	const loadContext = async () => {
		const ready = await servingContext();
		if (isNotReadyReason(ready)) throw notServingError(ready);
		return ready;
	};

	const rateLimiters = createRateLimiters(options);
	const { api } = getEndpoints<Options>(loadContext, rateLimiters);
	const wrappedApi = wrapEndpoints(api);
	// SAFETY: `createEndpointTree` always registers the `testClocks` namespace with an `advance` route.
	const testClocksApi = wrappedApi.testClocks as WrappedEndpointTree;
	// SAFETY: `createEndpointTree` always registers `testClocks.advance` as a leaf endpoint.
	const testClocksAdvance = testClocksApi.advance as WrappedEndpoint;
	const testClocks = {
		...testClocksApi,
		advanceAndWait: createAdvanceAndWait(senlyContext, testClocksAdvance),
	};
	const pluginNamespaces = Object.fromEntries(
		(options.plugins ?? []).flatMap((plugin) =>
			plugin.endpoints instanceof Function
				? [
						[
							pluginIdToNamespace(plugin.id),
							createPluginNamespaceProxy(
								loadContext,
								pluginIdToNamespace(plugin.id),
							),
						] as const,
					]
				: [],
		),
	);

	const routers: Partial<Record<string, ReturnType<typeof router>>> = {};
	let callbacks: ReturnType<typeof configuredCallbacks> | undefined;

	type PaymentBase = {
		handler: Payment["handler"];
		options: Options;
		$ERROR_CODES: typeof SENLY_BASE_ERROR_CODES;
		$context: Promise<PaymentContext<Options>>;
		$queues: Payment["$queues"];
		$schema: Payment["$schema"];
		logger: typeof logger;
		close: () => Promise<void>;
		x402: Payment["x402"];
	};

	const payment: PaymentBase = {
		// STRUCTURAL: runtime-supplied second fetch argument (Bun Server, Node { incoming }, Cloudflare env, or { remoteAddress }) parsed by rememberSocketAddress.
		handler: async (request: Request, connection?: unknown) => {
			if (isReadyRequest(request, options.basePath || "/api/billing")) {
				return readiness.answer(request);
			}
			let ctx: Awaited<typeof senlyContext>;
			try {
				const ready = await servingContext();
				if (isNotReadyReason(ready)) return answerNotReady(request, ready);
				ctx = ready;
			} catch (error) {
				logger.error(
					error instanceof Error ? error : new Error(String(error)),
					{
						details: { operation: "startup" },
					},
				);
				const requestId = requestIdFor(request);
				return Response.json(
					{
						error: {
							type: "api_error",
							code: "STARTUP_FAILED",
							status: 500,
							message:
								!configured && isDevelopment() && error instanceof Error
									? error.message
									: "Billing failed to start. The server log has the cause.",
							request_id: requestId,
							timestamp: realClock.now().getTime(),
							...API_ERROR_GUIDANCE.STARTUP_FAILED,
						},
					} satisfies ApiErrorEnvelope,
					{ status: 500, headers: { [REQUEST_ID_HEADER]: requestId } },
				);
			}
			return withProviderScope(ctx.paymentRegistry, async () => {
				const basePath = ctx.options.basePath || "/api/billing";
				if (!ctx.options.baseURL) {
					if (!mayDeriveBaseURLFromRequest(providerEnvironment)) {
						throw baseURLRequiredError(providerEnvironment);
					}
					const baseURL = getBaseURL(undefined, basePath, request, false);
					if (baseURL) {
						ctx.baseURL = baseURL;
						ctx.options.baseURL = getOrigin(ctx.baseURL) || undefined;
					} else {
						throw new SenlyError(
							"Could not get base URL from request. Please provide a valid base URL.",
						);
					}
				}
				const boundedRequest = await boundRequestBody(request);
				if (!boundedRequest) {
					const requestId = requestIdFor(request);
					return Response.json(
						{
							error: {
								type: "invalid_request_error",
								code: "REQUEST_BODY_TOO_LARGE",
								status: 413,
								message: "Request body is larger than 1 MB.",
								request_id: requestId,
								timestamp: realClock.now().getTime(),
								...API_ERROR_GUIDANCE.REQUEST_BODY_TOO_LARGE,
							},
						} satisfies ApiErrorEnvelope,
						{ status: 413, headers: { [REQUEST_ID_HEADER]: requestId } },
					);
				}
				rememberSocketAddress(request, boundedRequest, connection);
				if (
					ctx.paymentRegistry.configured &&
					ctx.serving?.status !== "not_ready"
				) {
					const dispatch = (callbacks ??= configuredCallbacks(
						ctx.paymentRegistry.configured,
					));
					const response = await runWithAdapter(ctx.adapter, () =>
						dispatch(widenContext(ctx), boundedRequest),
					);
					if (response) return response;
				}
				const notServing = await answerUnlessServing(
					boundedRequest,
					ctx.serving ?? { status: "ready" },
					() => answerIntakeRequest(widenContext(ctx), boundedRequest),
				);
				if (notServing) return notServing;
				if (
					ctx.smsSender?.handler &&
					isSmsCallback(boundedRequest, ctx.baseURL)
				)
					return ctx.smsSender.handler(boundedRequest);
				if (ctx.options.email?.verifyWebhook) {
					const response = await answerEmailWebhook(
						ctx.options,
						boundedRequest,
						new URL(ctx.baseURL).pathname,
					);
					if (response) return response;
				}
				const routeServerOnly = isDevelopment()
					? devApiAccess(
							boundedRequest.headers.get("authorization"),
							ctx.secret,
							realClock.now(),
						)
					: null;
				const { handler } = (routers[routeServerOnly ?? "none"] ??= router(
					ctx,
					{
						routeServerOnly: routeServerOnly ?? undefined,
					},
				));
				return traceRequest(
					ctx.tracing ?? noopTracing,
					boundedRequest,
					async () =>
						await runWithAdapter(ctx.adapter, () => handler(boundedRequest)),
				);
			});
		},
		options,
		$context: senlyContext,
		$ERROR_CODES: SENLY_BASE_ERROR_CODES,
		get $queues() {
			return loadContext().then((ctx) => ctx.internalQueues);
		},
		$schema,
		logger,
		close: async () => {
			if (isSchemaIntrospectionRun()) return;
			readiness.stop();
			started?.stop();
			const ctx = await senlyContext.catch(() => undefined);
			await ctx?.close?.();
		},
		x402: {
			protect: (protectOptions: X402ProtectOptions) =>
				createX402Protect(
					() => loadContext().then(widenContext),
					protectOptions,
				),
		},
	};
	Object.assign(
		payment,
		{ $api: api },
		wrappedApi,
		{ testClocks },
		pluginNamespaces,
	);
	// SAFETY: `payment` holds every static `Payment` member plus `$api`, all wrapped `SenlyEndpointTree` routes, `testClocks.advanceAndWait`, and plugin namespace proxies.
	return payment as Payment<Options>;
};
