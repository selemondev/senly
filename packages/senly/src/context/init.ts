import {
	SchemaMigratingError,
	SchemaVersionMismatchError,
	SenlyError,
} from "@senly/errors";
import { flushRuntimeLogs } from "@senly/logger";
import { isProductionEnv, isStudioRun } from "@senly/std-env";

import { getAdapter } from "@/core/db/adapters/get-adapter";

import { createEndpointTree } from "../api";
import { toPaymentEndpoints } from "../api/payment-endpoints";
import { createProviderCircuitBreakers } from "../circuit-breaker";
import { ClockPrompt } from "../payments/clock-prompt";
import { startWorkerHeartbeats } from "../payments/observe/worker-heartbeat";
import { createPaymentRegistry } from "../payments/provider-registry";
import { createX402Facilitator } from "../payments/x402/facilitator";
import { readX402FacilitatorSettings } from "../payments/x402/facilitator-settings";
import { inspectPluginCallbackIntake } from "../plugins/callback-intake";
import { startPluginHookReplay } from "../plugins/lifecycle";
import { resolveSenlyPlugins } from "../plugins/runtime";
import {
	providerCallbackBase,
	trackTunnelURL,
} from "../plugins/tunnel/tunnel-url";
import type { SenlyWrappedEndpointTree } from "../plugins/types";
import { buildProviderCatalog } from "../providers/catalog";
import { type NetworkCheckRow } from "../providers/check";
import {
	checkConfiguredNetworks,
	captureProviders,
	inspectConfigured,
	type ProviderInspection,
	connectProviders,
	type ConfiguredProviders,
} from "../providers/configured";
import { readStoredMode, readStoredPins } from "../providers/load";
import { bindProviderScope, providerScope } from "../providers/scope";
import { logProvidersStartupLine } from "../providers/startup-line";
import type {
	EnvSnapshot,
	InstanceMode,
	ProvidersReport,
} from "../providers/types";
import { loadBullmq } from "../queue/bullmq";
import { convertLegacyQueueJobs } from "../queue/convert-legacy-jobs";
import { closeQueue, createQueues } from "../queue/queues/queue.config";
import { registerScheduledJobs } from "../queue/scheduler";
import { shutdownWorker } from "../queue/workers/shutdown";
import { createWorkers, shutdownWorkers } from "../queue/workers/worker.config";
import { resolveQueueConnection } from "../redis/queue-connection";
import { createRateLimiters } from "../redis/rate-limit";
import {
	logStartupWarning,
	replaceRunningSenly,
	type RunningSenly,
} from "../runtime/instance";
import { isIntakeRun, logIntakeStart } from "../runtime/intake";
import { connectSms } from "../sms/sender";
import { recordCoreBoot } from "../telemetry/boot";
import { createTracing } from "../tracing";
import type { PaymentContext } from "../types/context";
import type { SenlyOptions } from "../types/init";
import type { ApiVersion } from "../utils/version";
import { now } from "./clock";
import { createPaymentContext, widenContext } from "./create-payment-context";
import {
	LossyDecimalError,
	refuseLossyDecimals,
	refuseUnservableSchema,
	SchemaIncompleteError,
	watchSchemaVersion,
} from "./schema-guard";

const wrapPluginRoutes = (
	routes: NonNullable<PaymentContext["plugins"][number]["rpcEndpoints"]>,
	ctx: PaymentContext,
): SenlyWrappedEndpointTree => toPaymentEndpoints(routes, ctx);

type RouteEndpoint = {
	readonly path: string;
	readonly options?: {
		readonly method?: string | readonly string[] | undefined;
	};
};

type RouteNode = RouteEndpoint | RouteTree;

interface RouteTree {
	readonly [key: string]: RouteNode;
}

const isEndpoint = (value: RouteNode): value is RouteEndpoint =>
	value instanceof Function && "path" in value;

const isRouteTree = (value: RouteNode): value is RouteTree =>
	!(value instanceof Function) && value instanceof Object;

const getRouteMethods = (method: string | readonly string[] | undefined) =>
	Array.isArray(method) ? method : [method ?? "GET"];

const collectRouteSignatures = (
	input: RouteTree,
	owner: string,
	seen: Map<string, string>,
) => {
	for (const value of Object.values(input)) {
		if (isEndpoint(value)) {
			for (const method of getRouteMethods(value.options?.method)) {
				const signature = `${method.toUpperCase()} ${value.path}`;
				const existing = seen.get(signature);

				if (existing) {
					throw new SenlyError(
						`Plugin route collision detected for '${signature}' between '${existing}' and '${owner}'.`,
					);
				}

				seen.set(signature, owner);
			}
			continue;
		}

		if (isRouteTree(value)) {
			collectRouteSignatures(value, owner, seen);
		}
	}
};

const startSenly = async <Options extends SenlyOptions>(
	options: Options,
	providerEnvironment: EnvSnapshot,
	running: RunningSenly,
	configured?: ConfiguredProviders,
): Promise<PaymentContext<Options>> => {
	running.own(flushRuntimeLogs);
	await loadBullmq();
	await options.storage?.preload?.();
	const redisConnection = options.redis;

	const intake = isIntakeRun();
	const { adapter, reader } = await getAdapter(options);

	const ctx = await createPaymentContext(adapter, options);
	ctx.close = running.close;
	ctx.serving = intake ? { status: "intake" } : { status: "ready" };
	const coreCallbackPaths = new Set<string>();
	if (intake) logIntakeStart(ctx.logger);
	if (!reader && !intake) {
		logStartupWarning(
			ctx.logger,
			"The database option is an adapter factory, so Senly cannot read the stored schema version and starts without the schema version guard. Pass the pg Pool, mysql2 pool or Kysely instance as database to turn the guard on.",
			{ domain: "runtime", action: "schema.guard_off", outcome: "degraded" },
		);
	}
	if (reader && !intake) {
		try {
			await refuseUnservableSchema(reader);
		} catch (error) {
			if (
				error instanceof SchemaMigratingError ||
				error instanceof SchemaVersionMismatchError ||
				error instanceof SchemaIncompleteError
			) {
				throw error;
			}
			const unreadable = new SenlyError(
				`Senly could not read the schema version from the database: ${error instanceof Error ? error.message : String(error)}. Check the database connection, then restart the server.`,
				{ cause: error },
			);
			ctx.logger.error(unreadable, {
				domain: "runtime",
				action: "schema.start_refused",
				outcome: "failed",
			});
			throw unreadable;
		}
		try {
			await refuseLossyDecimals(reader);
		} catch (error) {
			const refused =
				error instanceof LossyDecimalError
					? error
					: new SenlyError(
							`Senly could not read a decimal value back from the database: ${error instanceof Error ? error.message : String(error)}. Check the database connection, then restart the server.`,
							{ cause: error },
						);
			ctx.logger.error(refused, {
				domain: "runtime",
				action: "decimals.start_refused",
				outcome: "failed",
			});
			throw refused;
		}
	}
	const runtimeCtx = widenContext(ctx);

	let storedMode: InstanceMode | null = null;
	let storedPins: Readonly<Record<string, string>> | undefined;
	if (!intake) {
		try {
			storedMode = await readStoredMode(ctx.internalAdapter);
		} catch (error) {
			const unreadable = new SenlyError(
				"Senly could not read the stored payment mode from the payment_instance_state table. Run `senly migrate`, check the database connection, then restart the server.",
				{ cause: error },
			);
			ctx.logger.error(unreadable, {
				domain: "runtime",
				action: "providers.stored_mode_unreadable",
				outcome: "failed",
			});
			if (reader || configured) throw unreadable;
		}
		try {
			storedPins = await readStoredPins(ctx.internalAdapter);
		} catch (error) {
			const unreadable = new SenlyError(
				"Senly could not read the pinned receiving accounts from the provider_network_accounts table. Run `senly migrate`, check the database connection, then restart the server.",
				{ cause: error },
			);
			ctx.logger.error(unreadable, {
				domain: "runtime",
				action: "providers.stored_pins_unreadable",
				outcome: "failed",
			});
			if (reader || configured) throw unreadable;
		}
	}
	const definitions = configured ?? captureProviders({});

	const connected = await connectProviders(definitions, {
		baseURL: providerCallbackBase(
			ctx.baseURL,
			definitions.mode,
			ctx.options.plugins,
		),
		storedMode,
		pins: storedPins,
		store: ctx.internalAdapter,
		stamp: !intake && !isStudioRun(),
		running,
	});
	const providers = connected.report;
	ctx.paymentRegistry = createPaymentRegistry(
		connected,
		definitions.providers,
		buildProviderCatalog(definitions, connected.registry.methods),
	);
	const scope = {
		catalog: ctx.paymentRegistry.catalog,
		environment: providerEnvironment,
		redis: options.redis,
	};
	bindProviderScope(ctx.paymentRegistry, scope);
	return providerScope.run(scope, async () => {
		if (options.testClocks && !intake) {
			for (const [id, provider] of Object.entries(definitions.providers)) {
				const twin = ClockPrompt.from(id, provider, widenContext(ctx));
				if (twin) ctx.paymentRegistry.registerTwin(twin);
			}
		}
		ctx.networkDirectory = providers.providers.flatMap((provider) =>
			provider.networks.map((network) => ({
				id: network.id,
				name: network.name,
				provider: provider.adapterId,
				explorerTxTemplate:
					definitions.transfers
						.find((t) => t.catalog().adapterId === provider.adapterId)
						?.catalog()
						.networks.find((n) => n.id === network.id)?.explorerTxTemplate ??
					null,
			})),
		);
		running.own(async () => ctx.paymentRegistry.shutdown());
		const x402Settings = readX402FacilitatorSettings(
			providerEnvironment,
			providers,
		);
		if (x402Settings.state === "configured") {
			const facilitator = createX402Facilitator({
				settings: x402Settings,
				logger: ctx.logger,
			});
			ctx.x402Facilitator = facilitator;
			running.own(async () => facilitator.shutdown());
		}
		logProvidersStartupLine(ctx.logger, providers, {
			production: isProductionEnv(),
			studio: isStudioRun(),
		});
		const tracing = await createTracing(options.tracing);
		ctx.tracing = tracing;

		const queueConnection = resolveQueueConnection(
			redisConnection.getRawClient(),
			options.queueConnection,
		);
		if (!queueConnection) {
			throw new SenlyError(
				"Background queues require a BullMQ-compatible Redis connection. " +
					"The configured Redis adapter cannot supply one (a REST-only adapter " +
					"such as Upstash has no ioredis-compatible connection). Provide an " +
					"explicit `queueConnection` in the createSenly options, or " +
					"use the ioRedis adapter so its connection is reused.",
			);
		}

		const internalQueues = createQueues(
			{
				connection: queueConnection,
				prefix: "senly",
				testClocks: options.testClocks === true,
				email: options.email !== undefined,
				sms: options.sms !== undefined,
			},
			options.queues,
		);
		ctx.internalQueues = internalQueues;
		ctx.queueConnection = queueConnection;
		running.own(async () => {
			await Promise.allSettled(Object.values(internalQueues).map(closeQueue));
		});
		if (options.sms && internalQueues.sms) {
			ctx.smsSender = await connectSms(
				options.sms,
				ctx.baseURL,
				internalQueues.sms,
				redisConnection.prefixKey("sms"),
			);
		}
		if (!internalQueues.email) {
			logStartupWarning(
				ctx.logger,
				"No email adapter is configured, so Senly sends no customer emails (invoices, reminders, trial and cancellation notices). Pass `email` to createSenly to send them.",
				{ domain: "runtime", action: "email.disabled", outcome: "info" },
			);
		}

		const stopTrackingTunnel = trackTunnelURL(ctx);
		running.own(async () => stopTrackingTunnel());

		const routeSignatures = new Map<string, string>();
		collectRouteSignatures(
			createEndpointTree(createRateLimiters(ctx.options)),
			"core",
			routeSignatures,
		);
		const callbackPrefix = new URL(
			ctx.baseURL || "https://localhost",
		).pathname.replace(/\/$/, "");
		for (const callback of connected.registry.callbacks) {
			const path = new URL(callback.url).pathname.slice(callbackPrefix.length);
			const signature = `${callback.method} ${path}`;
			if (
				routeSignatures.has(signature) ||
				coreCallbackPaths.has(path.slice(1))
			) {
				throw new SenlyError(
					`Payment callback conflicts with a core route at ${path}.`,
				);
			}
			routeSignatures.set(signature, callback.registration);
			coreCallbackPaths.add(path);
		}
		const { diagnostics: callbackIntakeDiagnostics } =
			inspectPluginCallbackIntake(ctx.options.plugins, { coreCallbackPaths });
		if (callbackIntakeDiagnostics.length > 0) {
			throw new SenlyError(callbackIntakeDiagnostics.join("\n"));
		}
		const resolvedPlugins = intake
			? []
			: await resolveSenlyPlugins(ctx, routeSignatures, coreCallbackPaths);
		running.own(async () => {
			for (const plugin of resolvedPlugins) {
				if (plugin.jobWorker) await shutdownWorker(plugin.jobWorker);
				if (plugin.jobQueue) await closeQueue(plugin.jobQueue);
			}
		});

		ctx.pluginApiNamespaces = Object.fromEntries(
			resolvedPlugins.map((plugin) => [
				plugin.namespace,
				plugin.rpcEndpoints
					? wrapPluginRoutes(plugin.rpcEndpoints, runtimeCtx)
					: {},
			]),
		);

		for (const transfer of definitions.transfers) {
			const source = providers.providers.find(
				(p) => p.adapterId === transfer.catalog().adapterId,
			);
			if (!source)
				throw new SenlyError(
					"Transfer provider missing from the activation report.",
				);
			const input = { mode: definitions.mode, pins: storedPins, now };
			if (source.status === "active") {
				ctx.paymentRegistry.register(await transfer.connect(input));
			}
			if (source.networks.some((n) => n.state === "account_pending")) {
				ctx.paymentRegistry.registerWatchOnly(
					await transfer.connect({ ...input, watchOnly: true }),
				);
			}
			if (options.testClocks && !intake && transfer.twin) {
				ctx.paymentRegistry.registerTwin(await transfer.twin());
			}
		}
		ctx.paymentRegistry.router();
		if (!isStudioRun() && !intake) {
			const breakers = createProviderCircuitBreakers(ctx.paymentRegistry);
			running.own(async () => {
				breakers.webhook.shutdown();
			});
			// SAFETY: ctx.version is validated as a supported ApiVersion during context initialization.
			const apiVersion = ctx.version as ApiVersion;
			try {
				await convertLegacyQueueJobs({
					queues: internalQueues,
					context: runtimeCtx,
					adapter: runtimeCtx.adapter,
					internalAdapter: ctx.internalAdapter,
					apiVersion,
				});
			} catch (error) {
				ctx.logger.error(
					error instanceof Error ? error : new Error(String(error)),
					{ details: { operation: "convert_legacy_queue_jobs" } },
				);
				throw error;
			}
			const workers = createWorkers({
				context: runtimeCtx,
				connection: queueConnection,
				prefix: "senly",
				adapter: runtimeCtx.adapter,
				internalAdapter: ctx.internalAdapter,
				apiVersion,

				breakers,
				queues: internalQueues,
				webhookSecret: ctx.secret,
				emailAdapter: options.email,
				tracing,
			});
			running.own(() => shutdownWorkers(workers));
			const stopHeartbeats = await startWorkerHeartbeats({
				redis: redisConnection,
				paymentRegistry: ctx.paymentRegistry,
				logger: ctx.logger,
			});
			running.own(stopHeartbeats);
			const stopHookReplay = startPluginHookReplay(
				resolvedPlugins,
				ctx.internalAdapter,
			);
			running.own(async () => stopHookReplay());

			// Best effort, so a Redis error cannot tear down workers already running.
			try {
				await registerScheduledJobs(internalQueues, ctx.paymentRegistry);
			} catch (error) {
				ctx.logger.error(
					error instanceof Error ? error : new Error(String(error)),
					{ details: { operation: "register_scheduled_jobs" } },
				);
			}
		}
		if (!intake) {
			try {
				await ctx.internalAdapter.ensureInvoiceNumberSequence();
			} catch (error) {
				ctx.logger.error(
					error instanceof Error ? error : new Error(String(error)),
					{ details: { operation: "ensure_invoice_number_sequence" } },
				);
			}

			try {
				await ctx.internalAdapter.sealLegacyLicenseKeys();
			} catch (error) {
				ctx.logger.error(
					error instanceof Error ? error : new Error(String(error)),
					{ details: { operation: "seal_legacy_license_keys" } },
				);
			}
		}

		if (reader && !intake) {
			const stopWatching = watchSchemaVersion(reader, (mismatch) => {
				ctx.serving = {
					status: "not_ready",
					reason: "schema_version_mismatch",
				};
				ctx.logger.error(mismatch, {
					domain: "runtime",
					action: "schema.version_mismatch",
					outcome: "failed",
				});
				void running.close();
			});
			running.own(async () => stopWatching());
		}

		void recordCoreBoot(options, runtimeCtx);
		return ctx;
	});
};

// A hot reload replaces only the workers consuming the same Redis queues.
function queueOwner(options: SenlyOptions) {
	const connection = resolveQueueConnection(
		options.redis.getRawClient(),
		options.queueConnection,
	);
	if (!connection) return Symbol();
	const address = "options" in connection ? connection.options : connection;
	const url = address?.url ? URL.parse(address.url) : null;
	const host = url?.hostname || address?.host;
	if (!host) return connection;
	const port = url?.port || (address.port ?? 6379);
	const db =
		url?.pathname.slice(1) || url?.searchParams.get("db") || (address.db ?? 0);
	return JSON.stringify([
		host.replace(/^\[|\]$/g, ""),
		Number(port),
		Number(db),
	]);
}

export const init = async <Options extends SenlyOptions>(
	options: Options,
	providerEnvironment: EnvSnapshot,
	configured?: ConfiguredProviders,
): Promise<PaymentContext<Options>> => {
	const running = await replaceRunningSenly(
		isStudioRun() || isIntakeRun() ? Symbol() : queueOwner(options),
	);
	try {
		return await providerScope.run(
			{ catalog: [], environment: providerEnvironment, redis: options.redis },
			() => startSenly(options, providerEnvironment, running, configured),
		);
	} catch (error) {
		await running.close();
		throw error;
	}
};

export const checkProviderNetworks = async (
	options: ProviderInspection & {
		timeoutMs?: number;
		signal?: AbortSignal;
	} = {},
): Promise<{ report: ProvidersReport; networks: NetworkCheckRow[] }> => {
	const configured = inspectConfigured(options);
	return checkConfiguredNetworks(
		configured,
		options.timeoutMs ?? 5000,
		options.signal,
	);
};
