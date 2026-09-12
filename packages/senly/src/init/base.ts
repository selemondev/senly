import { SenlyError } from "@senly/errors";
import { SENLY_BASE_ERROR_CODES } from "@senly/errors/base-error-codes";
import { buildSchema } from "@senly/schema/engine";
import { env, isProductionEnv } from "@senly/std-env";

import { SENLY_SCHEMA_VERSION } from "@/core/db/schema";
import { resolveSenlyTablesAtVersion } from "@/core/schema-registry";

import { getEndpoints, router } from "../api";
import { runWithAdapter } from "../context";
import { pluginIdToNamespace } from "../plugins/runtime";
import { pluginSchemasToSchemaPlugins } from "../plugins/schema-bridge";
import type { SenlyWrappedEndpoint } from "../plugins/types";
import { createRateLimiters } from "../redis/rate-limit";
import { createServiceAppLogger } from "../runtime/logging";
import type { PaymentContext } from "../types/context";
import type { SenlyOptions } from "../types/init";
import type { Payment } from "../types/payment";
import { getBaseURL, getOrigin } from "../utils/url";
import { formatEnvironmentIssues, validateEnvironment } from "./environment";
import { assessPerimeterExposure } from "./perimeter";

// STRUCTURAL: the structural view of an endpoint as the SDK reaches it — after
// `getEndpoints` has erased per-route types into a `Record`. Each endpoint
// declares and parses its own body/query schema, and this wrapper is generic
// over every route in the router, so no single payload or result type exists
// at this layer.
type WrappedEndpoint = {
	(data?: unknown): Promise<unknown>;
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

const wrapEndpoints = (
	endpoints: Record<string, EndpointLike>,
): WrappedEndpointTree => {
	const wrapped: WrappedEndpointTree = {};
	for (const [key, value] of Object.entries(endpoints)) {
		if (typeof value === "function" || "path" in value) {
			const endpoint = value as WrappedEndpoint;
			// STRUCTURAL: the RPC dispatch edge. `data` is forwarded verbatim as
			// the resolved endpoint's `query` or `body`, and that endpoint owns the
			// schema that parses it; the wrapper never sees which route it is.
			wrapped[key] = async (data?: unknown) => {
				const method = endpoint.options?.method;
				if (method === "GET" || method === "DELETE") {
					return endpoint({ query: data ?? {} });
				}
				return endpoint({ body: data });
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
	// STRUCTURAL: this callable is returned as a `SenlyWrappedEndpoint`, whose
	// published signature is `(data?: unknown) => Promise<unknown>` because the
	// route is resolved by name from a plugin's namespace tree at call time.
	const callable = async (data?: unknown) => {
		const paymentContext = await ctx;
		const namespaceTree = paymentContext.pluginApiNamespaces[namespace];
		const route = getNestedValue(namespaceTree, path);

		if (typeof route !== "function") {
			// The namespace proxy is mounted for every plugin that declares
			// endpoints (rpc-ness is unknowable before the context resolves), so
			// distinguish "plugin has no SDK surface" from a plain typo.
			if (!namespaceTree || Object.keys(namespaceTree).length === 0) {
				throw new SenlyError(
					`Plugin namespace '${namespace}' declares no rpc-scoped endpoints; '${namespace}.${path.join(".")}' is not callable from the SDK.`,
				);
			}

			throw new SenlyError(
				`Unknown plugin route '${namespace}.${path.join(".")}'.`,
			);
		}

		return (route as SenlyWrappedEndpoint)(data);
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
/**
 * Initialize Senly.
 *
 * ```ts
 * import { createSenly } from "@senly/core";
 * import Redis from "ioredis";
 * import { ioRedisAdapter } from "@senly/core/redis";
 * import { resendAdapter } from "@senly/email/resend-adapter";
 *
 * const senly = createSenly({
 *   appName: "Acme",
 *   baseURL: "https://api.acme.com",
 *   secret: process.env.SENLY_SECRET,
 *   database: pool,
 *   redis: ioRedisAdapter({ client: new Redis() }),
 *
 *   queue: {
 *     webhook: { ttl: { failed: 14 * 86400 } },
 *   },
 *
 *   email: {
 *     adapter: resendAdapter({ apiKey: "re_..." }),
 *     from: "billing@acme.com",
 *     brandName: "Acme Corp",
 *   },
 * });
 *
 * // Mount as HTTP handler
 * app.all("/api/billing/*", (req, res) => senly.handler(req));
 *
 * // Direct access — no .api nesting
 * const customer = await billing.customers.create(
 *   name: "Acme", email: "billing@acme.com" ,
 * });
 *
 * await billing.subscriptions.create({
 *    customer_id: customer.id, price_id: "price_..." ,
 * });
 */
/**
 * When the schema CLI introspects an application's senly instance
 * (`senly generate --instance <file>`), constructing the instance must not
 * connect to Redis or start queue workers — the CLI only reads `options`.
 * The flag is scoped to that subprocess; normal construction is unaffected.
 */
const isSchemaIntrospectionRun = (): boolean =>
	process.env.SENLY_INTROSPECT === "1";

export const initSenly = <Options extends SenlyOptions>(
	options: Options,
	initFn: (options: Options) => Promise<PaymentContext<Options>>,
): Payment<Options> => {
	// Runtime logging is initialized once, synchronously at the top of the
	// init flow (src/core/context/init.ts); creating the app logger here
	// needs no init of its own.
	const logger = createServiceAppLogger(options);
	// Under introspection the context promise never settles: nothing may boot,
	// and the CLI exits after reading `options` without awaiting anything.
	const senlyContext = isSchemaIntrospectionRun()
		? (new Promise<never>(() => {}) as Promise<PaymentContext<Options>>)
		: initFn(options);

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

	// Accrual VAT recognition requires the finalization (Option B) model, which
	// is not implemented. Reject it at init rather than silently mis-booking tax
	// under the cash-basis capture split (merchant-ledger.md §8).
	if (options.tax?.vatBasis === "accrual") {
		throw new SenlyError(
			"tax.vatBasis 'accrual' is not supported: accrual VAT requires the finalization model. Use 'cash' (the default).",
		);
	}

	// Fail fast on a misconfigured environment (missing/empty Daraja credentials, etc.)
	// instead of surfacing an undefined secret deep in a money operation. Skipped under
	// schema introspection, where the CLI reads options without booting the money paths.
	// Studio runs are local developer sessions: a missing provider credential
	// must not block browsing data/logs/queues. Money paths still fail at use
	// time with the same errors they always would — loudly, per call.
	const isStudioRun = process.env.SENLY_STUDIO === "1";
	if (!isSchemaIntrospectionRun() && !(isStudioRun && !isProductionEnv())) {
		const environment = validateEnvironment(process.env, {
			production: isProductionEnv(),
		});
		if (!environment.ok) {
			throw new SenlyError(
				`Invalid environment configuration — the server cannot start:\n${formatEnvironmentIssues(environment.issues)}`,
			);
		}

		// F1: this deployment's security boundary is the network perimeter (no in-process
		// auth). Warn if no trusted origins are configured in production so the absent CSRF
		// layer is not mistaken for access control.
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

	const rateLimiters = createRateLimiters();
	const { api } = getEndpoints<Options>(senlyContext, rateLimiters);
	const wrappedApi = wrapEndpoints(api);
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

	// Compile the schema at the selected version so the registry pin reaches
	// package-level validation and the CLI introspects the exact runtime IR.
	// Plugin-declared tables are composed into the SAME compilation: the CLI
	// reads `$schema` off this instance, so `senly generate --instance` emits
	// DDL/Drizzle/types for plugin tables (customer_auth_links et al.) without
	// any CLI-side plugin awareness. Manifests are read synchronously and no
	// plugin code runs here, so SENLY_INTROSPECT stays side-effect-free.
	const $schema = buildSchema({
		schemaVersion: options.version ?? SENLY_SCHEMA_VERSION,
		tables: resolveSenlyTablesAtVersion(options.version ?? SENLY_SCHEMA_VERSION)
			.tables,
		plugins: pluginSchemasToSchemaPlugins(options.plugins ?? []),
	});

	return {
		handler: async (request: Request) => {
			const ctx = await senlyContext;
			const basePath = ctx.options.basePath || "/api/billing";
			if (!ctx.options.baseURL) {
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
			const { handler } = router(ctx);
			return runWithAdapter(ctx.adapter, () => handler(request));
		},
		options,
		$context: senlyContext,
		$ERROR_CODES: SENLY_BASE_ERROR_CODES,
		$queues: senlyContext.then((ctx) => ctx.internalQueues),
		$schema,
		// The same tree `wrapEndpoints` flattens below — published so a caller
		// holding this instance can address a `:id` route. Building a second
		// tree instead would mean a second rate-limiter facade and a surface
		// that can drift from the one the router serves.
		$api: api,
		logger,
		...wrappedApi,
		...pluginNamespaces,
	} as unknown as Payment<Options>;
};
