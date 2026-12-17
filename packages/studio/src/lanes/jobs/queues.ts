import * as z from "zod";

import type { JobsQueue, QueueLike } from "./queue-like";

export type JobsInstance = {
	$queues?: Promise<object | undefined> | undefined;
	$context?: Promise<unknown> | undefined;
};

const REQUIRED_METHODS = [
	"toKey",
	"getJobCounts",
	"isPaused",
	"getWorkersCount",
	"getJobs",
	"getJob",
	"getJobLogs",
	"getJobSchedulers",
	"pause",
	"resume",
	"clean",
	"add",
] as const satisfies readonly (keyof QueueLike)[];

const method = z.custom<(...args: never[]) => void>(
	(value) => value instanceof Function,
);

const servableQueueSchema = z.object({
	name: z.string(),
	...Object.fromEntries(REQUIRED_METHODS.map((name) => [name, method])),
});

const isQueueLike = (value: unknown): value is QueueLike =>
	value instanceof Object &&
	"getBackend" in value &&
	servableQueueSchema.safeParse(value).success;

const pluginWithQueueSchema = z.object({
	namespace: z.string(),
	jobQueue: z.unknown(),
});

const contextWithPluginsSchema = z.object({
	plugins: z.array(z.unknown()),
});

const pluginQueues = async (
	context: Promise<unknown> | undefined,
): Promise<{ key: string; queue: unknown }[]> => {
	if (context === undefined) return [];
	let ctx: unknown;
	try {
		ctx = await context;
	} catch {
		return [];
	}
	const parsedContext = contextWithPluginsSchema.safeParse(ctx);
	if (!parsedContext.success) return [];
	return parsedContext.data.plugins.flatMap((plugin) => {
		const parsedPlugin = pluginWithQueueSchema.safeParse(plugin);
		if (!parsedPlugin.success || parsedPlugin.data.jobQueue == null) {
			return [];
		}
		return [
			{
				key: `plugin:${parsedPlugin.data.namespace}`,
				queue: parsedPlugin.data.jobQueue,
			},
		];
	});
};

export const resolveJobsQueues = async (
	instance: JobsInstance,
): Promise<JobsQueue[] | null> => {
	const core = (await instance.$queues) ?? {};
	const candidates = [
		...Object.entries(core)
			.filter(([, queue]) => queue !== undefined && queue !== null)
			.map(([key, queue]) => ({ key, queue })),
		...(await pluginQueues(instance.$context)),
	];
	if (candidates.length === 0) return null;

	const queues: JobsQueue[] = [];
	const seen = new Set<string>();
	for (const candidate of candidates) {
		if (!isQueueLike(candidate.queue)) return null;
		if (seen.has(candidate.queue.name)) continue;
		seen.add(candidate.queue.name);
		queues.push({ key: candidate.key, queue: candidate.queue });
	}
	return queues;
};
