import { createHash } from "node:crypto";

import { SenlyError } from "@senly/errors";
import { createLogContext, type LogFieldInput } from "@senly/logger";
import { E164_PHONE_PATTERN } from "@senly/shared";
import type { EndpointOptions, StrictEndpoint } from "better-call";
import type { Job, Queue, Worker } from "bullmq";
import * as z from "zod";

import {
	createRateLimitMiddleware,
	createSlidingWindowRateLimitMiddleware,
	RATE_LIMIT_CATEGORIES,
} from "../api/middlewares/rate-limit";
import { toPaymentEndpoints } from "../api/payment-endpoints";
import { enqueueWebhookDeliveriesForEvent } from "../api/utils/dispatch-webhooks";
import { emitEvent } from "../api/utils/emit-events";
import { setInvoiceExternalReference } from "../invoices/external-references";
import {
	bullmq,
	isUnrecoverableError,
	unrecoverableError,
} from "../queue/bullmq";
import { enqueueEmail, enqueueSms } from "../queue/queues/jobs";
import { failFastConnection } from "../queue/queues/queue.config";
import { RateLimitStore } from "../redis/store";
import { setReportingValue } from "../reporting/reporting-values";
import type { EventType } from "../schemas";
import type { PaymentContext } from "../types/context";
import type { DBAdapter } from "../types/db/adapter";
import type { SenlyOptions } from "../types/init";
import { inspectPluginCallbackIntake } from "./callback-intake";
import type { SenlyPluginGraph, SenlyPluginNode } from "./collect";
import { queuePluginLifecycleHook } from "./lifecycle";
import { EndpointRegistry } from "./registries";
import type {
	SenlyAnyPlugin,
	SenlyPayloadSchema,
	SenlyPluginContext,
	SenlyPluginEndpointScope,
	SenlyPluginEndpointTree,
	SenlyPluginEventData,
	SenlyPluginEvents,
	SenlyPluginJobMap,
	SenlyPluginLogger,
	SenlyPluginMiddlewareMount,
	SenlyPluginSchema,
	SenlyWrappedEndpointTree,
} from "./types";
import { deliverUsageAlert, USAGE_ALERT_JOB } from "./usage-alerts";

const endpointScopeSchema = z.object({
	scope: z.enum(["http", "server", "rpc"]),
});

const publicHttpCallbackSchema = z.object({
	scope: z.literal("http"),
	public: z.literal(true),
});

const isStrictEndpoint = (
	value: unknown,
): value is StrictEndpoint<string, EndpointOptions, unknown> =>
	value instanceof Function && "path" in value;

const getEndpointScope = (
	endpoint: StrictEndpoint<string, EndpointOptions, unknown>,
): SenlyPluginEndpointScope => {
	const parsed = endpointScopeSchema.safeParse(endpoint.options?.metadata);
	return parsed.success ? parsed.data.scope : "rpc";
};

const filterPluginEndpoints = (
	endpoints: SenlyPluginEndpointTree,
	target: "sdk" | "router" | "server",
): SenlyPluginEndpointTree => {
	const filtered: SenlyPluginEndpointTree = {};

	for (const [key, value] of Object.entries(endpoints)) {
		if (isStrictEndpoint(value)) {
			const scope = getEndpointScope(value);
			const include =
				target === "sdk"
					? scope === "rpc"
					: target === "router"
						? scope === "rpc" || scope === "http"
						: scope === "server";

			if (include) {
				filtered[key] = value;
			}

			continue;
		}

		if (value instanceof Object) {
			const nested = filterPluginEndpoints(value, target);
			if (Object.keys(nested).length > 0) {
				filtered[key] = nested;
			}
		}
	}

	return filtered;
};

const getRouteMethods = (method: EndpointOptions["method"] | undefined) =>
	Array.isArray(method) ? method : [method ?? "GET"];

const collectEndpointSignatures = (
	input: SenlyPluginEndpointTree,
	owner: string,
	seen: Map<string, string>,
	diagnostics: string[],
) => {
	for (const value of Object.values(input)) {
		if (isStrictEndpoint(value)) {
			for (const method of getRouteMethods(value.options?.method)) {
				const signature = `${method.toUpperCase()} ${value.path}`;
				const existing = seen.get(signature);

				if (existing) {
					diagnostics.push(
						`Endpoint collision for '${signature}' between '${existing}' and '${owner}'.`,
					);
					continue;
				}

				seen.set(signature, owner);
			}
			continue;
		}

		if (value instanceof Object) {
			collectEndpointSignatures(value, owner, seen, diagnostics);
		}
	}
};

const collectPublicHttpPostPaths = (
	input: SenlyPluginEndpointTree | undefined,
	paths: Set<string>,
): void => {
	if (!input) return;

	for (const value of Object.values(input)) {
		if (isStrictEndpoint(value)) {
			const parsed = publicHttpCallbackSchema.safeParse(
				value.options?.metadata,
			);
			if (
				parsed.success &&
				getRouteMethods(value.options?.method).some(
					(method) => method.toUpperCase() === "POST",
				)
			) {
				paths.add(value.path);
			}
			continue;
		}

		if (value instanceof Object) {
			collectPublicHttpPostPaths(value, paths);
		}
	}
};

const middlewareMatchesPath = (pattern: string, path: string): boolean => {
	if (pattern.endsWith("/*")) {
		const base = pattern.slice(0, -2);
		return path === base || path.startsWith(`${base}/`);
	}

	return pattern === path;
};

const applyPluginMiddlewares = (
	endpoints: SenlyPluginEndpointTree,
	mounts: readonly SenlyPluginMiddlewareMount[],
): SenlyPluginEndpointTree => {
	if (mounts.length === 0) {
		return endpoints;
	}

	const wrapped: SenlyPluginEndpointTree = {};

	for (const [key, value] of Object.entries(endpoints)) {
		if (isStrictEndpoint(value)) {
			const matching = mounts.filter((mount) =>
				middlewareMatchesPath(mount.path, value.path),
			);

			if (matching.length === 0) {
				wrapped[key] = value;
				continue;
			}

			const wrappedEndpoint = async (inputContext: never) => {
				for (const mount of matching) {
					await mount.middleware(inputContext);
				}

				return value(inputContext);
			};

			wrapped[key] = Object.assign(wrappedEndpoint, value);
			continue;
		}

		if (value instanceof Object) {
			wrapped[key] = applyPluginMiddlewares(value, mounts);
		}
	}

	return wrapped;
};

// STRUCTURAL: the schema comes from the plugin's own declaration, so the host has no domain type for the result.
const parseWithPayloadSchema = async (
	schema: SenlyPayloadSchema,
	value: unknown,
	describe: string,
): Promise<unknown> => {
	if ("parse" in schema) {
		return schema.parse(value);
	}

	const result = await schema["~standard"].validate(value);
	if ("issues" in result && result.issues?.length) {
		throw new SenlyError(
			`${describe}: ${result.issues.map((issue) => issue.message).join(", ")}`,
		);
	}

	return "value" in result ? result.value : value;
};

type PluginLogValue = LogFieldInput["details"];

// STRUCTURAL: plugin logger variadic arguments accept any runtime value; converts each argument into a `LogFieldValue`.
const toLogFieldValue = (value: unknown): PluginLogValue => {
	if (
		value === null ||
		value === undefined ||
		value instanceof Date ||
		value instanceof Error ||
		value instanceof RegExp ||
		value instanceof URL
	) {
		return value;
	}
	const tag = Object.prototype.toString.call(value);
	if (
		tag === "[object String]" ||
		tag === "[object Number]" ||
		tag === "[object Boolean]" ||
		tag === "[object BigInt]"
	) {
		// SAFETY: `Object.prototype.toString` matched a primitive log field tag.
		return value as string | number | boolean | bigint;
	}
	if (Array.isArray(value)) {
		return value.map(toLogFieldValue);
	}
	if (value instanceof Object) {
		const record: Record<string, PluginLogValue> = {};
		for (const [key, entry] of Object.entries(value)) {
			record[key] = toLogFieldValue(entry);
		}
		return record;
	}
	return String(value);
};

export const createPluginLogger = (pluginId: string): SenlyPluginLogger => {
	let context: LogFieldInput = {
		domain: "plugin",
		plugin: {
			id: pluginId,
		},
	};

	const emit = (
		level: "debug" | "info" | "warn" | "error",
		message: string,
		args: unknown[],
	) => {
		const logger = createLogContext(context);
		const fields: LogFieldInput = {
			action: `plugin.${level}`,
		};
		if (args.length > 0) {
			fields.details = { args: args.map(toLogFieldValue) };
		}

		if (level === "error") {
			logger.error(message, fields);
		} else if (level === "warn") {
			logger.warn(message, fields);
		} else {
			logger.info(message, {
				...fields,
				level,
			});
		}
	};

	return {
		set(nextContext) {
			context = {
				...context,
				...nextContext,
			};
		},
		debug(message, ...args) {
			emit("debug", message, args);
		},
		info(message, ...args) {
			emit("info", message, args);
		},
		warn(message, ...args) {
			emit("warn", message, args);
		},
		error(message, ...args) {
			emit("error", message, args);
		},
	};
};

export type ResolvedSenlyPlugin = {
	id: string;
	namespace: string;
	version?: string | undefined;
	endpoints?: SenlyPluginEndpointTree | undefined;
	rpcEndpoints?: SenlyPluginEndpointTree | undefined;
	serverEndpoints?: SenlyPluginEndpointTree | undefined;
	wrappedServerEndpoints?: SenlyWrappedEndpointTree | undefined;
	schema?: SenlyPluginSchema | undefined;
	events?: SenlyPluginEvents | undefined;
	jobQueue?: Queue | undefined;
	startJobWorker?: (() => Worker) | undefined;
	jobWorker?: Worker | undefined;
	plugin: SenlyAnyPlugin;
	hookTimeoutMs?: number | undefined;
	pluginContext: SenlyPluginContext;
};

type EvaluatedPlugin = {
	node: SenlyPluginNode;
	pluginContext: SenlyPluginContext;
	endpointTree: SenlyPluginEndpointTree | undefined;
	jobDefinitions: SenlyPluginJobMap;
	setJobQueue: (queue: Queue | null) => void;
};

type RuntimePaymentContext<Options extends SenlyOptions> = Omit<
	PaymentContext<Options>,
	"adapter"
> & { adapter: DBAdapter };

const widenContext = <Options extends SenlyOptions>(
	ctx: PaymentContext<Options>,
): PaymentContext => {
	// SAFETY: `Options extends SenlyOptions` only narrows `options` and `adapter.createSchema(options)`, which plugin runtime helpers do not invoke with widened options.
	return ctx as RuntimePaymentContext<Options>;
};

// Keep the owning runtime available to built-in workers without retaining a request
// or exposing the full payment context on the public plugin API.
const pluginRuntimes = new WeakMap<SenlyPluginContext, PaymentContext>();
export const pluginPaymentContext = (
	plugin: SenlyPluginContext,
): PaymentContext => {
	const context = pluginRuntimes.get(plugin);
	if (!context) throw new SenlyError("Plugin runtime is not initialized.");
	return context;
};

type BuiltPluginContext = {
	pluginContext: SenlyPluginContext;
	setJobDefinitions: (definitions: SenlyPluginJobMap) => void;
	setJobQueue: (queue: Queue | null) => void;
	getJobDefinitions: () => SenlyPluginJobMap;
};

const buildPluginContext = <Options extends SenlyOptions>(
	ctx: PaymentContext<Options>,
	node: SenlyPluginNode,
	endpointRegistry: EndpointRegistry,
	rateLimitStore: RateLimitStore,
): BuiltPluginContext => {
	const { plugin, namespace } = node;
	const logger = createPluginLogger(plugin.id);
	const runtimeCtx = widenContext(ctx);

	let jobDefinitions: SenlyPluginJobMap = {};
	let jobQueue: Queue | null = null;

	const pluginContext: SenlyPluginContext = {
		pluginId: plugin.id,
		namespace,
		appName: ctx.appName,
		get baseURL() {
			return ctx.baseURL;
		},
		get splitPayouts() {
			return (
				ctx.paymentRegistry?.configured?.payoutSources.flatMap((source) =>
					source.splitPayout ? [source.splitPayout] : [],
				) ?? []
			);
		},
		get providerCallbacks() {
			const registry = ctx.paymentRegistry?.configured;
			if (!registry) return [];
			const sources = new Map(registry.sources.map((s) => [s.registration, s]));
			return registry.callbacks.map(({ registration, type, url, relay }) => {
				const { providerId, mode } = sources.get(registration)!;
				return { providerId, mode, kind: type, url, relay };
			});
		},
		get tunnelURL() {
			return ctx.tunnelURL;
		},
		version: ctx.version,
		secret: ctx.secret,
		options: ctx.options,
		adapter: runtimeCtx.adapter,
		internalAdapter: runtimeCtx.internalAdapter,
		runtimeEvents: ctx.runtimeEvents,
		lifecycle: {
			customerResolved(event) {
				return queuePluginLifecycleHook(
					runtimeCtx.plugins,
					"onCustomerResolved",
					event,
				);
			},
			customerCreated(event) {
				return queuePluginLifecycleHook(
					runtimeCtx.plugins,
					"onCustomerCreated",
					event,
				);
			},
		},
		endpoints: endpointRegistry,
		logger,
		rateLimit(options) {
			if (options instanceof Object) {
				return createSlidingWindowRateLimitMiddleware(
					rateLimitStore,
					options.key ?? `plugin:${plugin.id}`,
					{
						maxRequests: options.max,
						windowSeconds: options.window,
					},
					ctx.options.rateLimit?.enabled,
				);
			}

			if (!RATE_LIMIT_CATEGORIES.has(options)) {
				throw new SenlyError(
					`Unknown rate limit category '${options}' requested by plugin '${plugin.id}'.`,
				);
			}

			return createRateLimitMiddleware(
				rateLimitStore,
				options,
				ctx.options.rateLimit,
			);
		},
		events: {
			async emit(name, data, emitOptions) {
				const definition = Object.values(node.events).find(
					(event) => event.name === name,
				);

				if (!definition) {
					throw new SenlyError(
						`Plugin '${plugin.id}' emitted undeclared event '${name}'. Declare it in the plugin's 'events'.`,
					);
				}

				const payload = definition.schema
					? await parseWithPayloadSchema(
							definition.schema,
							data,
							`Invalid payload for plugin event '${name}'`,
						)
					: data;

				// SAFETY: plugin event names are validated against `node.events` and accepted by `createEvent`'s open string union.
				const eventType = name as EventType;
				// SAFETY: plugin events carry either `SenlyPluginEventData` or the declared plugin schema's parsed output object.
				const eventData = payload as SenlyPluginEventData;
				const event = await runtimeCtx.internalAdapter.createEvent({
					type: eventType,
					data: eventData,
					object_type: emitOptions?.objectType,
					object_id: emitOptions?.objectId,
					api_version: ctx.version,
					idempotency_key: emitOptions?.idempotencyKey,
				});

				emitEvent(runtimeCtx, {
					type: name,
					data: eventData,
				});

				if (definition.webhook) {
					await enqueueWebhookDeliveriesForEvent(event, runtimeCtx);
				}

				return event;
			},
		},
		jobs: {
			async enqueue(name, payload, jobOptions) {
				const definition = jobDefinitions[name];

				if (!definition) {
					throw new SenlyError(
						`Plugin '${plugin.id}' enqueued undeclared job '${name}'. Declare it in the plugin's 'jobs'.`,
					);
				}

				if (!jobQueue) {
					logger.warn(
						`Job '${name}' enqueue skipped because the plugin queue is not initialized.`,
					);
					return null;
				}

				return jobQueue.add(name, payload, {
					...definition.options,
					...jobOptions,
				});
			},
		},
		email: {
			enqueue(data) {
				if (!ctx.internalQueues) {
					logger.warn(
						"Email enqueue skipped because internal queues are not initialized.",
					);
					return Promise.resolve(null);
				}

				return enqueueEmail(ctx.internalQueues, data);
			},
		},
		sms: {
			async enqueue(data, { idempotencyKey }) {
				if (!ctx.internalQueues?.sms) return null;
				if (!E164_PHONE_PATTERN.test(data.to))
					throw new SenlyError("Use an E.164 recipient number for SMS.");
				const key = z.string().trim().min(1).parse(idempotencyKey);
				const id = createHash("sha256")
					.update(JSON.stringify([plugin.id, key]))
					.digest("hex");
				return enqueueSms(
					ctx.internalQueues,
					{ ...data, source: "plugin" },
					"sms-plugin-" + id,
				);
			},
		},
		invoices: {
			setExternalReference(invoiceId, reference) {
				return setInvoiceExternalReference(
					runtimeCtx,
					{ namespace, pluginId: plugin.id },
					invoiceId,
					reference,
				);
			},
		},
		reporting: {
			set(resource, id, value) {
				return setReportingValue(runtimeCtx, resource, id, value);
			},
		},
	};

	pluginRuntimes.set(pluginContext, runtimeCtx);
	return {
		pluginContext,
		setJobDefinitions: (definitions) => {
			jobDefinitions = definitions;
		},
		setJobQueue: (queue) => {
			jobQueue = queue;
		},
		getJobDefinitions: () => jobDefinitions,
	};
};

export const linkPlugins = <Options extends SenlyOptions>(
	ctx: PaymentContext<Options>,
	graph: SenlyPluginGraph,
	coreEndpointSignatures: Map<string, string>,
): ResolvedSenlyPlugin[] => {
	const endpointRegistry = new EndpointRegistry();
	const rateLimitStore = new RateLimitStore();
	const runtimeCtx = widenContext(ctx);

	const evaluated: EvaluatedPlugin[] = graph.nodes.map((node) => {
		const { pluginContext, setJobDefinitions, setJobQueue, getJobDefinitions } =
			buildPluginContext(ctx, node, endpointRegistry, rateLimitStore);

		// SAFETY: plugin `endpoints` factories return nested `StrictEndpoint` trees whose entries are validated by `isStrictEndpoint` at runtime.
		const endpointTree = node.plugin.endpoints?.(pluginContext) as
			| SenlyPluginEndpointTree
			| undefined;

		if (node.plugin.jobs) {
			setJobDefinitions(node.plugin.jobs(pluginContext));
		}

		return {
			node,
			pluginContext,
			endpointTree,
			jobDefinitions: getJobDefinitions(),
			setJobQueue,
		};
	});

	const signatures = new Map(coreEndpointSignatures);
	const diagnostics: string[] = [];
	const publicHttpPostPathsByPlugin = new Map<string, Set<string>>();

	for (const entry of evaluated) {
		if (
			entry.node.plugin.usageAlert &&
			Object.hasOwn(entry.jobDefinitions, USAGE_ALERT_JOB)
		) {
			diagnostics.push(
				`[${entry.node.plugin.id}] Job '${USAGE_ALERT_JOB}' is reserved for usage alerts.`,
			);
		}
		if (!entry.endpointTree) continue;

		const routed = filterPluginEndpoints(entry.endpointTree, "router");
		collectEndpointSignatures(
			routed,
			entry.node.plugin.id,
			signatures,
			diagnostics,
		);

		if (entry.node.plugin.callbackIntake?.length) {
			const publicHttpPostPaths = new Set<string>();
			collectPublicHttpPostPaths(entry.endpointTree, publicHttpPostPaths);
			publicHttpPostPathsByPlugin.set(
				entry.node.plugin.id,
				publicHttpPostPaths,
			);
		}
	}

	const callbackIntake = inspectPluginCallbackIntake(
		evaluated.map((entry) => entry.node.plugin),
	);
	diagnostics.push(...callbackIntake.diagnostics);

	for (const entry of callbackIntake.entries) {
		if (
			!publicHttpPostPathsByPlugin.get(entry.pluginId)?.has(`/${entry.path}`)
		) {
			diagnostics.push(
				`[${entry.pluginId}] Callback intake path '${entry.path}' must match a POST endpoint mounted by this plugin with metadata { scope: 'http', public: true }.`,
			);
		}
	}

	if (diagnostics.length > 0) {
		throw new SenlyError(
			`Plugin endpoint validation failed with ${diagnostics.length} error(s):\n${diagnostics
				.map((diagnostic) => `  - ${diagnostic}`)
				.join("\n")}`,
		);
	}

	const resolved: ResolvedSenlyPlugin[] = [];

	for (const entry of evaluated) {
		const { node, pluginContext, endpointTree } = entry;
		const { plugin, namespace } = node;
		const mounts = plugin.middlewares ?? [];

		const routedEndpoints = endpointTree
			? applyPluginMiddlewares(
					filterPluginEndpoints(endpointTree, "router"),
					mounts,
				)
			: undefined;
		const rpcEndpoints = endpointTree
			? filterPluginEndpoints(endpointTree, "sdk")
			: undefined;
		const serverEndpoints = endpointTree
			? filterPluginEndpoints(endpointTree, "server")
			: undefined;
		const wrappedServerEndpoints =
			serverEndpoints && Object.keys(serverEndpoints).length > 0
				? toPaymentEndpoints(serverEndpoints, runtimeCtx)
				: undefined;

		if (wrappedServerEndpoints) {
			endpointRegistry.register(namespace, wrappedServerEndpoints);
		}

		let jobQueue: Queue | undefined;
		let startJobWorker: (() => Worker) | undefined;

		const alertHandlers = plugin.usageAlert && {
			send: plugin.usageAlert,
			cancel: plugin.usageAlertCancelled,
		};
		if (alertHandlers || Object.keys(entry.jobDefinitions).length > 0) {
			if (!ctx.queueConnection) {
				pluginContext.logger.warn(
					"Plugin declares jobs but no queue connection is available; jobs are disabled.",
				);
				entry.setJobQueue(null);
			} else {
				const queueName = `senly-plugin-${namespace}`;
				const connection = ctx.queueConnection;
				const { Queue, Worker } = bullmq();
				jobQueue = new Queue(queueName, {
					connection: failFastConnection(connection),
				});
				jobQueue.on("error", (error) => {
					pluginContext.logger.error(
						`Plugin job queue '${queueName}' reported an error.`,
						error,
					);
				});
				entry.setJobQueue(jobQueue);

				startJobWorker = () => {
					const worker = new Worker(
						queueName,
						async (job, token) => {
							if (alertHandlers && job.name === USAGE_ALERT_JOB) {
								return deliverUsageAlert(
									pluginContext,
									alertHandlers,
									job,
									token,
								);
							}
							const definition = entry.jobDefinitions[job.name];

							if (!definition) {
								throw unrecoverableError(
									`Plugin job '${job.name}' has no matching declaration.`,
								);
							}

							// SAFETY: the job was enqueued under `job.name`, so `job.data` matches that definition's payload type.
							await definition.handler(job.data as never, pluginContext);
						},
						{ connection },
					);
					const runOnFailed = async (job: Job, error: Error) => {
						const onFailed = entry.jobDefinitions[job.name]?.onFailed;
						if (!onFailed) return;
						try {
							// SAFETY: the job was enqueued under this name, so its data is that definition's payload.
							await onFailed(job.data as never, error, pluginContext);
						} catch (onFailedError) {
							pluginContext.logger.error(
								`Plugin job '${job.name}' onFailed handler failed.`,
								onFailedError,
							);
						}
					};
					worker.on("failed", (job, error) => {
						pluginContext.logger.error(
							`Plugin job '${job?.name ?? "unknown"}' failed.`,
							error,
						);
						if (!job) return;
						const exhausted =
							isUnrecoverableError(error) ||
							error.name === "UnrecoverableError" ||
							job.attemptsMade >= (job.opts.attempts ?? 1);
						if (exhausted) void runOnFailed(job, error);
					});
					worker.on("error", (error) => {
						pluginContext.logger.error(
							`Plugin job worker '${queueName}' reported an error.`,
							error,
						);
					});
					return worker;
				};
			}
		}

		resolved.push({
			id: plugin.id,
			namespace,
			version: plugin.version,
			endpoints: routedEndpoints,
			rpcEndpoints,
			serverEndpoints,
			wrappedServerEndpoints,
			schema: plugin.schema,
			events: plugin.events,
			jobQueue,
			startJobWorker,
			plugin,
			pluginContext,
			hookTimeoutMs: ctx.options.pluginHookTimeoutMs,
		});
	}

	ctx.pluginEndpoints = endpointRegistry;

	return resolved;
};
