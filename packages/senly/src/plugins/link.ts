import { SenlyError } from "@senly/errors";
import { createLogContext } from "@senly/logger";
import type { EndpointOptions, StrictEndpoint } from "better-call";
import type { Job, Queue, Worker } from "bullmq";

import {
	createRateLimitMiddleware,
	createSlidingWindowRateLimitMiddleware,
	RATE_LIMIT_CATEGORIES,
} from "../api/middlewares/rate-limit";
import { toPaymentEndpoints } from "../api/payment-endpoints";
import { enqueueWebhookDeliveriesForEvent } from "../api/utils/dispatch-webhooks";
import { emitEvent } from "../api/utils/emit-events";
import { setInvoiceExternalReference } from "../invoices/external-references";
import { ingestProviderCallback } from "../payments/provider-callback";
import { bullmq, isUnrecoverableError } from "../queue/bullmq";
import { enqueueEmail } from "../queue/queues/jobs";
import { failFastConnection } from "../queue/queues/queue.config";
import { RateLimitStore } from "../redis/store";
import type { EventType } from "../schemas";
import type { InternalAdapter, PaymentContext } from "../types/context";
import type { DBAdapter } from "../types/db/adapter";
import type { SenlyOptions } from "../types/init";
import type { RateLimitCategory } from "../types/redis";
import type { SenlyPluginGraph, SenlyPluginNode } from "./collect";
import { queuePluginLifecycleHook } from "./lifecycle";
import { EndpointRegistry } from "./registries";
import type {
	SenlyAnyPlugin,
	SenlyPayloadSchema,
	SenlyPluginContext,
	SenlyPluginEndpointScope,
	SenlyPluginEndpointTree,
	SenlyPluginEvents,
	SenlyPluginJobMap,
	SenlyPluginLogger,
	SenlyPluginMiddlewareMount,
	SenlyPluginSchema,
	SenlyWrappedEndpointTree,
} from "./types";

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

const isStrictEndpoint = (
	value: unknown,
): value is StrictEndpoint<string, EndpointOptions, unknown> =>
	typeof value === "function" && "path" in value;

const getEndpointScope = (
	endpoint: StrictEndpoint<string, EndpointOptions, unknown>,
): SenlyPluginEndpointScope => {
	const metadata = endpoint.options?.metadata;

	if (!isPlainObject(metadata)) {
		return "rpc";
	}

	const scope = metadata["scope"];
	return scope === "http" || scope === "server" || scope === "rpc"
		? scope
		: "rpc";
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

		if (typeof value === "object" && value !== null) {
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
	input: Record<string, unknown>,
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

		if (typeof value === "object" && value !== null) {
			collectEndpointSignatures(
				value as Record<string, unknown>,
				owner,
				seen,
				diagnostics,
			);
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

			Object.assign(wrappedEndpoint, value);
			wrapped[key] = wrappedEndpoint as unknown as StrictEndpoint<
				string,
				EndpointOptions,
				unknown
			>;
			continue;
		}

		if (typeof value === "object" && value !== null) {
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

export const createPluginLogger = (pluginId: string): SenlyPluginLogger => {
	let context: Record<string, unknown> = {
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
		const details = args.length ? { args } : undefined;
		const fields = {
			details,
			action: `plugin.${level}`,
		};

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
	pluginContext: SenlyPluginContext;
};

type EvaluatedPlugin = {
	node: SenlyPluginNode;
	pluginContext: SenlyPluginContext;
	endpointTree: SenlyPluginEndpointTree | undefined;
	jobDefinitions: SenlyPluginJobMap;
	setJobQueue: (queue: Queue | null) => void;
};

const buildPluginContext = <Options extends SenlyOptions>(
	ctx: PaymentContext<Options>,
	node: SenlyPluginNode,
	endpointRegistry: EndpointRegistry,
	rateLimitStore: RateLimitStore,
): {
	pluginContext: SenlyPluginContext;
	setJobDefinitions: (definitions: SenlyPluginJobMap) => void;
	setJobQueue: (queue: Queue | null) => void;
	getJobDefinitions: () => SenlyPluginJobMap;
} => {
	const { plugin, namespace } = node;
	const logger = createPluginLogger(plugin.id);
	const runtimeCtx = ctx as unknown as PaymentContext;

	let jobDefinitions: SenlyPluginJobMap = {};
	let jobQueue: Queue | null = null;

	const pluginContext: SenlyPluginContext = {
		pluginId: plugin.id,
		namespace,
		appName: ctx.appName,
		baseURL: ctx.baseURL,
		version: ctx.version,
		options: ctx.options,
		adapter: ctx.adapter as unknown as DBAdapter,
		internalAdapter: ctx.internalAdapter as unknown as InternalAdapter,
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
			if (typeof options === "string") {
				if (!RATE_LIMIT_CATEGORIES.has(options)) {
					throw new SenlyError(
						`Unknown rate limit category '${options}' requested by plugin '${plugin.id}'.`,
					);
				}

				return createRateLimitMiddleware(
					rateLimitStore,
					options as RateLimitCategory,
					ctx.options.rateLimit,
				);
			}

			return createSlidingWindowRateLimitMiddleware(
				rateLimitStore,
				options.key ?? `plugin:${plugin.id}`,
				{
					maxRequests: options.max,
					windowSeconds: options.window,
				},
				ctx.options.rateLimit?.enabled,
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

				const event = await runtimeCtx.internalAdapter.createEvent({
					type: name as EventType,
					data: payload as Record<string, unknown>,
					object_type: emitOptions?.objectType,
					object_id: emitOptions?.objectId,
					api_version: ctx.version,
					idempotency_key: emitOptions?.idempotencyKey,
				});

				emitEvent(runtimeCtx, {
					type: name,
					data: payload,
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
		paymentProviders: {
			register(provider) {
				runtimeCtx.paymentRegistry.register(provider);
			},
			receiveCallback(providerId, request) {
				return ingestProviderCallback(runtimeCtx, providerId, request);
			},
		},
	};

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
	const runtimeCtx = ctx as unknown as PaymentContext;

	const evaluated: EvaluatedPlugin[] = graph.nodes.map((node) => {
		const { pluginContext, setJobDefinitions, setJobQueue, getJobDefinitions } =
			buildPluginContext(ctx, node, endpointRegistry, rateLimitStore);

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

	for (const entry of evaluated) {
		if (!entry.endpointTree) continue;

		const routed = filterPluginEndpoints(entry.endpointTree, "router");
		collectEndpointSignatures(
			routed as Record<string, unknown>,
			entry.node.plugin.id,
			signatures,
			diagnostics,
		);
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

		if (Object.keys(entry.jobDefinitions).length > 0) {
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
						async (job) => {
							const definition = entry.jobDefinitions[job.name];

							if (!definition) {
								pluginContext.logger.warn(
									`Received job '${job.name}' with no matching declaration; skipping.`,
								);
								return;
							}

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
		});
	}

	ctx.pluginEndpoints = endpointRegistry;

	return resolved;
};
