import {
	SchemaMigratingError,
	SchemaVersionMismatchError,
	SenlyError,
	TestClocksDisabledError,
} from "@senly/errors";
import { flushRuntimeLogs } from "@senly/logger";
import { isProductionEnv, isStudioRun } from "@senly/std-env";

import { getAdapter } from "@/core/db/adapters/get-adapter";

import { createEndpointTree } from "../api";
import { toPaymentEndpoints } from "../api/payment-endpoints";
import { createProviderCircuitBreakers } from "../circuit-breaker";
import { startWorkerHeartbeats } from "../payments/observe/worker-heartbeat";
import { ProviderRegistry } from "../payments/provider-registry";
import { createX402Facilitator } from "../payments/x402/facilitator";
import { readX402FacilitatorSettings } from "../payments/x402/facilitator-settings";
import { inspectPluginCallbackIntake } from "../plugins/callback-intake";
import { startPluginHookReplay } from "../plugins/lifecycle";
import { resolveSenlyPlugins } from "../plugins/runtime";
import { trackTunnelURL } from "../plugins/tunnel/tunnel-url";
import type { SenlyWrappedEndpointTree } from "../plugins/types";
import { darajaCatalogEntry, loadCatalogPeer } from "../providers/catalog";
import { type NetworkCheckRow, runNetworkChecks } from "../providers/check";
import { DARAJA_CALLBACK_PATHS } from "../providers/daraja/callback-paths";
import {
	getToken,
	invalidateToken,
	shareDarajaTokenThrough,
} from "../providers/daraja/constant";
import {
	installDarajaSettings,
	parseDarajaSettings,
	requireDarajaSettings,
	resolveDarajaApiUrl,
} from "../providers/daraja/settings";
import { deliverToSenly } from "../providers/daraja/simulator";
import {
	installProviderEnvironment,
	loadProviders,
	providerRanOnInstance,
	readProviderEnvironment,
	readStoredMode,
	readStoredPins,
	stampModeOnFirstFullStart,
} from "../providers/load";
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
import { initializeRedis, resetRedis } from "../redis";
import { resolveQueueConnection } from "../redis/queue-connection";
import { createRateLimiters } from "../redis/rate-limit";
import {
	logStartupWarning,
	replaceRunningSenly,
	type RunningSenly,
} from "../runtime/instance";
import { isIntakeRun, logIntakeStart } from "../runtime/intake";
import { recordCoreBoot } from "../telemetry/boot";
import { createTracing } from "../tracing";
import type { PaymentContext } from "../types/context";
import type { DBAdapter } from "../types/db/adapter";
import type { SenlyOptions } from "../types/init";
import { initFetch } from "../utils/fetch";
import type { ApiVersion } from "../utils/version";
import { createPaymentContext } from "./create-payment-context";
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

type RuntimePaymentContext<Options extends SenlyOptions> = Omit<
	PaymentContext<Options>,
	"adapter"
> & { adapter: DBAdapter };

const widenContext = <Options extends SenlyOptions>(
	ctx: PaymentContext<Options>,
): PaymentContext => {
	// SAFETY: `Options extends SenlyOptions` only narrows `options` and `adapter.createSchema(options)`, which runtime helpers do not invoke with widened options.
	return ctx as RuntimePaymentContext<Options>;
};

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
): Promise<PaymentContext<Options>> => {
	running.own(flushRuntimeLogs);
	const darajaSettings = parseDarajaSettings(providerEnvironment, {
		baseURL: options.baseURL ?? null,
	});
	const uninstallDarajaSettings = installDarajaSettings(
		providerEnvironment,
		darajaSettings,
	);
	running.own(async () => uninstallDarajaSettings());
	const uninstallProviderEnvironment =
		installProviderEnvironment(providerEnvironment);
	running.own(async () => uninstallProviderEnvironment());
	await loadBullmq();
	await options.storage?.preload?.();
	resetRedis();
	const redisConnection = initializeRedis(options.redis);

	const intake = isIntakeRun();
	const { adapter, reader } = await getAdapter(options);

	const ctx = await createPaymentContext(adapter, options);
	ctx.close = running.close;
	ctx.serving = intake ? { status: "intake" } : { status: "ready" };
	const coreCallbackPaths = new Set<string>(DARAJA_CALLBACK_PATHS);
	const { diagnostics: callbackIntakeDiagnostics } =
		inspectPluginCallbackIntake(ctx.options.plugins, { coreCallbackPaths });
	if (callbackIntakeDiagnostics.length > 0) {
		throw new SenlyError(callbackIntakeDiagnostics.join("\n"));
	}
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
			if (reader) throw unreadable;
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
			if (reader) throw unreadable;
		}
	}
	const providerInput = {
		env: providerEnvironment,
		baseURL: options.baseURL ?? null,
		storedMode,
		pins: storedPins,
	};
	const activated = await loadProviders(providerInput);
	let providers = activated;
	if (!intake && !isStudioRun()) {
		try {
			providers = await stampModeOnFirstFullStart(
				ctx.internalAdapter,
				providerInput,
				activated,
			);
		} catch (error) {
			ctx.logger.error(
				new SenlyError(
					"Senly could not store the payment mode of a database that already holds payments in the payment_instance_state table. Check the database connection and that the database user can insert into payment_instance_state, then restart the server.",
					{ cause: error },
				),
				{
					domain: "runtime",
					action: "providers.stored_mode_unwritable",
					outcome: "failed",
				},
			);
		}
	}
	ctx.paymentRegistry = new ProviderRegistry(providers);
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

	shareDarajaTokenThrough(redisConnection);
	initFetch({
		baseURL: resolveDarajaApiUrl(),
		getToken,
		invalidateToken,
	});

	const internalQueues = createQueues(
		{
			connection: queueConnection,
			prefix: "senly",
			testClocks: options.testClocks === true,
			email: options.email !== undefined,
		},
		options.queues,
	);
	ctx.internalQueues = internalQueues;
	ctx.queueConnection = queueConnection;
	running.own(async () => {
		await Promise.allSettled(Object.values(internalQueues).map(closeQueue));
	});
	if (!internalQueues.email) {
		logStartupWarning(
			ctx.logger,
			"No email adapter is configured, so Senly sends no customer emails (invoices, reminders, trial and cancellation notices). Pass `email` to createSenly to send them.",
			{ domain: "runtime", action: "email.disabled", outcome: "info" },
		);
	}

	trackTunnelURL(ctx);

	const routeSignatures = new Map<string, string>();
	collectRouteSignatures(
		createEndpointTree(createRateLimiters(ctx.options)),
		"core",
		routeSignatures,
	);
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

	const {
		createDarajaAdapter,
		createDarajaClient,
		createInactiveDarajaAdapter,
		DARAJA_PROVIDER_ID,
	} = await import("../providers/daraja");
	const darajaActive =
		providers.providers.find(
			(provider) => provider.adapterId === DARAJA_PROVIDER_ID,
		)?.status === "active";
	const liveDarajaClient = createDarajaClient({
		getBaseURL: () => ctx.baseURL,
		getTunnelURL: () => ctx.tunnelURL,
		settings: () =>
			darajaSettings.ok ? darajaSettings.settings : requireDarajaSettings(),
		tracing,
	});
	const darajaAdapter =
		darajaActive && darajaSettings.ok
			? createDarajaAdapter({
					client: liveDarajaClient,
					settings: darajaSettings.settings,
					redis: options.redis,
				})
			: createInactiveDarajaAdapter(
					() => ctx.paymentRegistry.refusal(DARAJA_PROVIDER_ID, "operator"),
					liveDarajaClient,
				);
	ctx.paymentRegistry.registerWording(darajaAdapter);
	if (darajaActive && darajaSettings.ok) {
		ctx.paymentRegistry.register(darajaAdapter);
	} else {
		if (options.testClocks === true) {
			ctx.paymentRegistry.registerTwin(darajaAdapter);
		}
		if (
			intake ||
			(await providerRanOnInstance(
				ctx.internalAdapter,
				providers,
				darajaAdapter.id,
			).catch(() => true))
		) {
			ctx.paymentRegistry.registerRetired(darajaAdapter);
		}
	}
	const stablecoins = await import("../providers/stablecoins");
	const stablecoinAdapters =
		await stablecoins.createConfiguredStablecoinAdapters({
			env: providerEnvironment,
			report: providers,
			pins: storedPins,
			loadPeer: (providerKey, peerName) =>
				loadCatalogPeer(providerKey, undefined, peerName),
			includeTwins: options.testClocks === true,
		});
	for (const adapter of stablecoinAdapters.wording) {
		ctx.paymentRegistry.registerWording(adapter);
	}
	for (const adapter of stablecoinAdapters.live) {
		ctx.paymentRegistry.register(adapter);
	}
	for (const adapter of stablecoinAdapters.watchOnly) {
		ctx.paymentRegistry.registerWatchOnly(adapter);
	}
	for (const twin of stablecoinAdapters.twins) {
		ctx.paymentRegistry.registerTwin(twin);
	}
	ctx.paymentRegistry.router();
	running.own(async () => ctx.paymentRegistry.shutdown());
	const deliverSimulated = deliverToSenly(runtimeCtx);
	const darajaAdapterFor = async (testClockId: string | null) => {
		if (!testClockId) return darajaAdapter;
		if (options.testClocks !== true) throw new TestClocksDisabledError();
		return darajaCatalogEntry.twin({
			testClockId,
			internalAdapter: ctx.internalAdapter,
			deliver: deliverSimulated,
			queues: internalQueues,
			redis: options.redis,
			getBaseURL: () => ctx.baseURL,
		});
	};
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
			darajaAdapter,
			darajaAdapterFor,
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
			ctx.serving = { status: "not_ready", reason: "schema_version_mismatch" };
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
};

export const init = async <Options extends SenlyOptions>(
	options: Options,
	providerEnvironment: EnvSnapshot,
): Promise<PaymentContext<Options>> => {
	const running = await replaceRunningSenly();
	try {
		return await startSenly(options, providerEnvironment, running);
	} catch (error) {
		await running.close();
		throw error;
	}
};

export const checkProviderNetworks = async (
	options: {
		storedMode?: InstanceMode | null;
		baseURL?: string | null;
		timeoutMs?: number;
		signal?: AbortSignal;
	} = {},
): Promise<{ report: ProvidersReport; networks: NetworkCheckRow[] }> => {
	const env = readProviderEnvironment();
	const baseURL = options.baseURL ?? null;
	const report = await loadProviders({
		env,
		baseURL,
		storedMode: options.storedMode ?? null,
	});
	const networks = await runNetworkChecks({
		report,
		timeoutMs: options.timeoutMs ?? 5000,
		signal: options.signal,
		adapterFor: async (adapterId) => {
			const daraja = await import("../providers/daraja");
			if (adapterId === daraja.DARAJA_PROVIDER_ID) {
				const parsed = parseDarajaSettings(env, { baseURL });
				if (!parsed.ok) return null;
				return daraja.createDarajaAdapter({
					client: daraja.createDarajaClient({
						settings: () => parsed.settings,
					}),
					settings: parsed.settings,
				});
			}
			const stablecoins = await import("../providers/stablecoins");
			return stablecoins.createStablecoinAdapterForCheck({
				adapterId,
				env,
				report,
				loadPeer: (providerKey, peerName) =>
					loadCatalogPeer(providerKey, undefined, peerName),
			});
		},
	});
	return { report, networks };
};
