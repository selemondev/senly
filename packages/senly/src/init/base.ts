import { setTimeout as sleep } from "node:timers/promises";

import {
	SenlyError,
	TestClockAdvanceFailedError,
	TestClockNotFoundError,
	TestClocksNotAllowedInProductionError,
} from "@senly/errors";
import { SENLY_BASE_ERROR_CODES } from "@senly/errors/base-error-codes";
import { buildSchema } from "@senly/schema/engine";
import { env, isDevelopment, isProductionEnv } from "@senly/std-env";

import { SENLY_SCHEMA_VERSION } from "@/core/db/schema";
import { resolveSenlyTablesAtVersion } from "@/core/schema-registry";

import { getEndpoints, router, toCallError } from "../api";
import { runWithAdapter } from "../context";
import { realClock } from "../context/clock";
import type { ApiErrorEnvelope } from "../errors";
import { pluginIdToNamespace } from "../plugins/runtime";
import { pluginSchemasToSchemaPlugins } from "../plugins/schema-bridge";
import type { SenlyWrappedEndpoint } from "../plugins/types";
import { isSimulatorRequest } from "../providers/daraja/simulator/deliver";
import { createRateLimiters } from "../redis/rate-limit";
import { createServiceAppLogger, initRuntimeLogging } from "../runtime/logging";
import type { PaymentContext, TestClockResponse } from "../types/context";
import type { SenlyOptions } from "../types/init";
import type {
	Payment,
	SenlyCallOptions,
	TestClockAdvanceAndWait,
} from "../types/payment";
import { getBaseURL, getOrigin } from "../utils/url";
import { formatEnvironmentIssues, validateEnvironment } from "./environment";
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

// Path params ride in the same object as the body or query; split them out by the route's `:name` segments.
const splitPathParams = (names: string[], data: unknown) => {
	if (names.length === 0 || typeof data !== "object" || data === null) {
		return { params: undefined, rest: data };
	}
	const params: Record<string, unknown> = {};
	const rest: Record<string, unknown> = {};
	for (const [key, value] of Object.entries(data)) {
		if (names.includes(key)) params[key] = value;
		else rest[key] = value;
	}
	return { params, rest };
};

const wrapEndpoints = (
	endpoints: Record<string, EndpointLike>,
): WrappedEndpointTree => {
	const wrapped: WrappedEndpointTree = {};
	for (const [key, value] of Object.entries(endpoints)) {
		if (typeof value === "function" || "path" in value) {
			const endpoint = value as WrappedEndpoint;
			const paramNames = (endpoint.path ?? "")
				.split("/")
				.flatMap((segment) =>
					segment.startsWith(":") ? [segment.slice(1)] : [],
				);
			// STRUCTURAL: `data` is forwarded verbatim; the resolved endpoint owns the schema that parses it.
			wrapped[key] = async (data?: unknown, options?: SenlyCallOptions) => {
				const { params, rest } = splitPathParams(paramNames, data);
				const method = endpoint.options?.method;
				try {
					if (method === "GET" || method === "DELETE") {
						return await endpoint({
							...(params && { params }),
							query: rest ?? {},
						});
					}
					// Writes that dedupe demand a key; a fresh one per call matches an HTTP client sending its own.
					return await endpoint({
						...(params && { params }),
						body: rest,
						headers: {
							"idempotency-key": options?.idempotencyKey ?? crypto.randomUUID(),
						},
					});
				} catch (error) {
					throw toCallError(error);
				}
			};
		} else if (typeof value === "object" && value !== null) {
			wrapped[key] = wrapEndpoints(value as Record<string, EndpointLike>);
		} else {
			wrapped[key] = value as WrappedEndpoint;
		}
	}
	return wrapped;
};

const getNestedValue = (input: unknown, path: string[]) => {
	let current = input as Record<string, unknown> | undefined;

	for (const segment of path) {
		if (!current || typeof current !== "object") {
			return undefined;
		}

		current = current[segment] as Record<string, unknown> | undefined;
	}

	return current;
};

const createPluginNamespaceProxy = <Options extends SenlyOptions>(
	ctx: Promise<PaymentContext<Options>>,
	namespace: string,
	path: string[] = [],
): SenlyWrappedEndpoint => {
	// STRUCTURAL: the route is resolved by name from the plugin's namespace tree at call time.
	const callable = async (data?: unknown) => {
		const paymentContext = await ctx;
		const namespaceTree = paymentContext.pluginApiNamespaces[namespace];
		const route = getNestedValue(namespaceTree, path);

		if (typeof route !== "function") {
			// The proxy is mounted for every plugin with endpoints, so tell "no SDK surface" apart from a typo.
			if (!namespaceTree || Object.keys(namespaceTree).length === 0) {
				throw new SenlyError(
					`Plugin namespace '${namespace}' declares no rpc-scoped endpoints; '${namespace}.${path.join(".")}' is not callable from the SDK.`,
				);
			}

			throw new SenlyError(
				`Unknown plugin route '${namespace}.${path.join(".")}'.`,
			);
		}

		try {
			return await (route as SenlyWrappedEndpoint)(data);
		} catch (error) {
			throw toCallError(error);
		}
	};

	return new Proxy(callable, {
		get(_target, prop) {
			if (prop === "then") {
				return undefined;
			}

			if (typeof prop === "symbol") {
				return undefined;
			}

			return createPluginNamespaceProxy(ctx, namespace, [...path, prop]);
		},
		apply(_target, _thisArg, argArray) {
			return callable(argArray[0]);
		},
	}) as SenlyWrappedEndpoint;
};
const ADVANCE_POLL_INTERVAL_MS = 100;
const ADVANCE_DEFAULT_TIMEOUT_MS = 120_000;

const advanceFailedError = (clock: TestClockResponse) => {
	const context = clock.failure?.context ?? {};
	// SAFETY: the advance job stores TestClockAdvanceFailedError's own context as `failure.context`.
	const stored = context as {
		failed_at?: number;
		event?: { type: string; id: string };
		cause?: { code: string; message: string };
	};
	return new TestClockAdvanceFailedError({
		testClockId: clock.id,
		failedAt: stored.failed_at ?? clock.frozen_time,
		event: stored.event ?? { type: "unknown", id: "" },
		cause: stored.cause ?? {
			code: clock.failure?.code ?? "UNKNOWN",
			message: clock.failure?.message ?? "",
		},
	});
};

const createAdvanceAndWait =
	<Options extends SenlyOptions>(
		senlyContext: Promise<PaymentContext<Options>>,
		advance: WrappedEndpoint,
	): TestClockAdvanceAndWait =>
	async (id, { to, timeoutMs = ADVANCE_DEFAULT_TIMEOUT_MS }) => {
		await advance({ id, to });
		const ctx = await senlyContext;
		const deadline = performance.now() + timeoutMs;
		for (;;) {
			const clock = await runWithAdapter(ctx.adapter, () =>
				ctx.internalAdapter.findTestClockById(id),
			);
			if (!clock) throw new TestClockNotFoundError(id);
			if (clock.status === "READY") return clock;
			if (clock.status === "FAILED") throw advanceFailedError(clock);
			if (performance.now() >= deadline) {
				throw new SenlyError(
					`Test clock ${id} was still advancing after ${timeoutMs} ms. Check that the worker is running, or pass a larger timeoutMs.`,
				);
			}
			await sleep(ADVANCE_POLL_INTERVAL_MS);
		}
	};

// `senly generate --instance` only reads `options`, so that subprocess must not connect to Redis or start workers.
const isSchemaIntrospectionRun = (): boolean =>
	process.env.SENLY_INTROSPECT === "1";

// Daraja CallBackURL and ResultURL are built from the base URL, so a request's Host header may only supply it in development and test.
// `isTest()` is skipped because any truthy TEST variable turns it on.
const mayDeriveBaseURLFromRequest = (): boolean =>
	isDevelopment() || env.NODE_ENV === "test";

const baseURLRequiredError = () =>
	new SenlyError(
		`Set baseURL in createSenly options or the SENLY_URL environment variable. Only NODE_ENV=development or NODE_ENV=test derives it from the request (NODE_ENV is "${env.NODE_ENV ?? "unset"}").`,
	);

const MAX_REQUEST_BODY_BYTES = 1024 * 1024;
// The benefit file route reads multipart itself and caps it by Content-Length.
const BENEFIT_FILE_UPLOAD_PATH = /\/benefits\/[^/]+\/files$/;

/** better-call parses the whole body before route code runs; null when the body is over the cap. */
const boundRequestBody = async (request: Request): Promise<Request | null> => {
	if (!request.body || isSimulatorRequest(request)) return request;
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
	initFn: (options: Options) => Promise<PaymentContext<Options>>,
): Payment<Options> => {
	// Outside development Daraja calls the live API, so a test clock would fake payments next to real money.
	if (options.testClocks && !isDevelopment()) {
		throw new TestClocksNotAllowedInProductionError(env.NODE_ENV ?? "unset");
	}

	// Under introspection nothing may boot, so logging stays unconfigured and the context promise never settles.
	const loggingConfigured = isSchemaIntrospectionRun()
		? Promise.resolve()
		: initRuntimeLogging(options.appName || "Senly", options.logger);
	const logger = createServiceAppLogger(options, loggingConfigured);
	// Logging is configured first, so records emitted during adapter and Redis setup are already routed per env.
	const senlyContext = isSchemaIntrospectionRun()
		? (new Promise<never>(() => {}) as Promise<PaymentContext<Options>>)
		: loggingConfigured.then(() => initFn(options));

	if (!options.database) {
		throw new SenlyError(
			"Database is required. Provide a database connection.",
		);
	}

	if (!options.redis) {
		throw new SenlyError("Redis is required. Please provide a Redis client!");
	}

	if (!env.SENLY_WEBHOOK_SECRET && !options.secret) {
		throw new SenlyError(
			"Webhook Secret is required. Provide a secret for signing webhook secrets",
		);
	}

	if (env.SENLY_WEBHOOK_SECRET && options.secret) {
		throw new SenlyError(
			"Both 'SENLY_WEBHOOK_SECRET' env variable and 'secret' option are set. Please use only one to avoid conflicts.",
		);
	}

	// Accrual VAT needs the unimplemented finalization model, so reject it rather than mis-book tax.
	if (options.tax?.vatBasis === "accrual") {
		throw new SenlyError(
			"tax.vatBasis 'accrual' is not supported: accrual VAT requires the finalization model. Use 'cash' (the default).",
		);
	}

	// Skipped for introspection and local Studio runs, where money paths still fail loudly at use.
	const isStudioRun = process.env.SENLY_STUDIO === "1";
	if (!isSchemaIntrospectionRun() && !(isStudioRun && !isProductionEnv())) {
		const environment = validateEnvironment(process.env, {
			production: isProductionEnv(),
			baseURL: options.baseURL,
		});
		if (!environment.ok) {
			throw new SenlyError(
				`Invalid environment configuration — the server cannot start:\n${formatEnvironmentIssues(environment.issues)}`,
			);
		}

		if (
			!mayDeriveBaseURLFromRequest() &&
			!getBaseURL(options.baseURL, options.basePath)
		) {
			throw baseURLRequiredError();
		}

		// There is no in-process auth, so warn when production has no trusted origins to stop CSRF.
		const configuredOrigins = [
			...(options.baseURL ? [getOrigin(options.baseURL)] : []),
			...(options.trustedOrigins ?? []),
		].filter((origin): origin is string => Boolean(origin));
		const perimeter = assessPerimeterExposure(
			configuredOrigins,
			isProductionEnv(),
		);
		if (perimeter.warn && perimeter.message) {
			logger.logWarning(perimeter.message, {
				action: "security.perimeter.unprotected",
				outcome: "degraded",
			});
		}
	}

	const rateLimiters = createRateLimiters(options);
	const { api } = getEndpoints<Options>(senlyContext, rateLimiters);
	const wrappedApi = wrapEndpoints(api);
	// SAFETY: `createEndpointTree` always registers the `testClocks` namespace with an `advance` route.
	const testClocksApi = wrappedApi.testClocks as WrappedEndpointTree;
	const testClocks = {
		...testClocksApi,
		advanceAndWait: createAdvanceAndWait(
			senlyContext,
			testClocksApi.advance as WrappedEndpoint,
		),
	};
	const pluginNamespaces = Object.fromEntries(
		(options.plugins ?? [])
			.filter((plugin) => typeof plugin.endpoints === "function")
			.map((plugin) => [
				pluginIdToNamespace(plugin.id),
				createPluginNamespaceProxy(
					senlyContext,
					pluginIdToNamespace(plugin.id),
				),
			]),
	);

	// Plugin tables compile here so `senly generate --instance` emits them without running plugin code.
	const $schema = buildSchema({
		schemaVersion: options.version ?? SENLY_SCHEMA_VERSION,
		tables: resolveSenlyTablesAtVersion(options.version ?? SENLY_SCHEMA_VERSION)
			.tables,
		plugins: pluginSchemasToSchemaPlugins(options.plugins ?? []),
	});

	return {
		handler: async (request: Request) => {
			let ctx: Awaited<typeof senlyContext>;
			try {
				ctx = await senlyContext;
			} catch (error) {
				// Frameworks answer a thrown error with a bare 500; in development the cause is the fix.
				logger.error(
					error instanceof Error ? error : new Error(String(error)),
					{
						details: { operation: "startup" },
					},
				);
				return Response.json(
					{
						error: {
							type: "api_error",
							code: "STARTUP_FAILED",
							status: 500,
							message:
								isDevelopment() && error instanceof Error
									? error.message
									: "Billing failed to start. The server log has the cause.",
							timestamp: realClock.now().getTime(),
						},
					} satisfies ApiErrorEnvelope,
					{ status: 500 },
				);
			}
			const basePath = ctx.options.basePath || "/api/billing";
			if (!ctx.options.baseURL) {
				if (!mayDeriveBaseURLFromRequest()) throw baseURLRequiredError();
				const baseURL = getBaseURL(undefined, basePath, request, undefined);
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
				return Response.json(
					{
						error: {
							type: "api_error",
							code: "REQUEST_BODY_TOO_LARGE",
							status: 413,
							message: "Request body is larger than 1 MB.",
							timestamp: realClock.now().getTime(),
						},
					} satisfies ApiErrorEnvelope,
					{ status: 413 },
				);
			}
			// better-call writes middleware returns onto the context it is given, and the
			// router gives every request that same object, so each request gets a copy.
			const { handler } = router({ ...ctx });
			return runWithAdapter(ctx.adapter, () => handler(boundedRequest));
		},
		options,
		$context: senlyContext,
		$ERROR_CODES: SENLY_BASE_ERROR_CODES,
		$queues: senlyContext.then((ctx) => ctx.internalQueues),
		$schema,
		// The same tree the router serves, so `:id` routes stay addressable without a copy that could drift.
		$api: api,
		logger,
		...wrappedApi,
		testClocks,
		...pluginNamespaces,
	} as unknown as Payment<Options>;
};
