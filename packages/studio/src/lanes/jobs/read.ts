import * as z from "zod";

import { readHourly } from "./analytics";
import type {
	DelayedJob,
	JobCounts,
	JobDetail,
	JobListState,
	JobLogs,
	JobRef,
	JobSchedulers,
	JobState,
	JobsOverview,
	QueueSummary,
	RepeatableScheduler,
	RunList,
	RunListQuery,
	RunRow,
} from "./contract";
import {
	JOB_LIST_STATES,
	jobListStateSchema,
	jobStateSchema,
} from "./contract";
import { StudioJobsError } from "./errors";
import type { JobLike, JobsQueue, RedisLike } from "./queue-like";
import { isRedisLike } from "./queue-like";

const iso = (ms: number): string => new Date(ms).toISOString();

const isoOrNull = (ms: number | undefined): string | null =>
	ms !== undefined && Number.isFinite(ms) && ms > 0 ? iso(ms) : null;

const emptyCounts = (): JobCounts => ({
	active: 0,
	waiting: 0,
	"waiting-children": 0,
	prioritized: 0,
	delayed: 0,
	paused: 0,
	completed: 0,
	failed: 0,
});

export const findQueue = (
	queues: readonly JobsQueue[],
	name: string,
): JobsQueue => {
	const found = queues.find((candidate) => candidate.queue.name === name);
	if (found === undefined) {
		throw new StudioJobsError(
			"unknown_queue",
			`no queue named "${name}" is served by this instance.`,
		);
	}
	return found;
};

const WORKERS_TTL_MS = 10_000;
const workerCounts = new WeakMap<
	JobsQueue["queue"],
	{ at: number; count: Promise<number | null> }
>();

const workersOf = (queue: JobsQueue["queue"]): Promise<number | null> => {
	const now = Date.now();
	const cached = workerCounts.get(queue);
	if (cached !== undefined && now - cached.at < WORKERS_TTL_MS) {
		return cached.count;
	}
	const count = queue.getWorkersCount().catch(() => null);
	workerCounts.set(queue, { at: now, count });
	return count;
};

export const summarizeQueue = async (
	jobsQueue: JobsQueue,
): Promise<QueueSummary> => {
	const { queue } = jobsQueue;
	const [raw, paused, workers] = await Promise.all([
		queue.getJobCounts(...JOB_LIST_STATES),
		queue.isPaused(),
		workersOf(queue),
	]);
	const counts = emptyCounts();
	for (const state of JOB_LIST_STATES) counts[state] = raw[state] ?? 0;
	if (paused) {
		counts.paused += counts.waiting;
		counts.waiting = 0;
	}
	return { name: queue.name, key: jobsQueue.key, counts, paused, workers };
};

export const readOverview = async (
	queues: readonly JobsQueue[],
	now: Date,
): Promise<JobsOverview> => {
	const [summaries, hourly] = await Promise.all([
		Promise.all(queues.map(summarizeQueue)),
		readHourly(queues, now),
	]);
	const totals = emptyCounts();
	for (const summary of summaries) {
		for (const state of JOB_LIST_STATES) totals[state] += summary.counts[state];
	}
	return {
		queues: summaries.map((summary) => ({
			...summary,
			hourly:
				hourly.get(summary.name) ??
				Array.from({ length: 24 }, () => ({ completed: 0, failed: 0 })),
		})),
		totals,
		computedAt: now.toISOString(),
	};
};

const normalizeState = (state: string): JobState => {
	const parsed = jobStateSchema.safeParse(state);
	return parsed.success ? parsed.data : "unknown";
};

const typedPayloadSchema = z.object({ type: z.string() });
const nonEmptyStringSchema = z.string().min(1);
const finiteNumberSchema = z.number().finite();

const typeOf = (data: unknown): string | null => {
	const parsed = typedPayloadSchema.safeParse(data);
	return parsed.success ? parsed.data.type : null;
};

const CLOCK_KEY = /^test_?clock(_?id)?$/i;
const CLOCK_ID_PREFIX = "clock_";
const CLOCK_SCAN_DEPTH = 8;

// STRUCTURAL: recursively inspects arbitrary BullMQ job payload trees for a test clock identifier.
const testClockIdOf = (data: unknown, depth = 0): string | null => {
	if (
		!(data instanceof Object) ||
		data instanceof Function ||
		depth > CLOCK_SCAN_DEPTH
	) {
		return null;
	}
	for (const [key, value] of Object.entries(data)) {
		if (!CLOCK_KEY.test(key)) continue;
		const parsed = nonEmptyStringSchema.safeParse(value);
		if (parsed.success) {
			return parsed.data.startsWith(CLOCK_ID_PREFIX)
				? parsed.data
				: `${CLOCK_ID_PREFIX}${parsed.data}`;
		}
	}
	for (const value of Object.values(data)) {
		const found = testClockIdOf(value, depth + 1);
		if (found !== null) return found;
	}
	return null;
};

const toRunRow = (queue: string, job: JobLike, state: JobState): RunRow => ({
	queue,
	id: job.id ?? "",
	name: job.name,
	state,
	type: typeOf(job.data),
	createdAt: iso(job.timestamp),
	processedAt: isoOrNull(job.processedOn),
	finishedAt: isoOrNull(job.finishedOn),
	durationMs:
		job.finishedOn !== undefined && job.processedOn !== undefined
			? job.finishedOn - job.processedOn
			: null,
	attemptsMade: job.attemptsMade,
	failedReason: job.failedReason || null,
	repeatJobKey: job.repeatJobKey ?? null,
	maxAttempts: numberOpt(job, "attempts"),
	runAt: isoOrNull(runAtOf(job) ?? undefined),
	testClockId: testClockIdOf(job.data),
	data: job.data,
});

const numberOpt = (job: JobLike, key: string): number | null => {
	const value = Object.entries(job.opts).find(([name]) => name === key)?.[1];
	const parsed = finiteNumberSchema.safeParse(value);
	return parsed.success ? parsed.data : null;
};

const delayOf = (job: JobLike): number =>
	job.delay ?? numberOpt(job, "delay") ?? 0;

const runAtOf = (job: JobLike): number | null => {
	const delay = delayOf(job);
	if (delay <= 0) return null;
	const base =
		job.attemptsMade > 0 && job.processedOn !== undefined
			? job.processedOn
			: job.timestamp;
	return base + delay;
};

const parentOf = (
	queues: readonly JobsQueue[],
	job: JobLike,
): JobRef | null => {
	const parent = job.parent;
	if (parent?.id !== undefined) {
		const owner = queues.find(
			({ queue }) => queue.toKey("") === `${parent.queueKey}:`,
		);
		const queue =
			owner?.queue.name ??
			parent.queueKey.slice(parent.queueKey.indexOf(":") + 1);
		return { queue, id: parent.id };
	}
	if (job.parentKey === undefined) return null;
	for (const { queue } of queues) {
		const prefix = queue.toKey("");
		if (job.parentKey.startsWith(prefix)) {
			return { queue: queue.name, id: job.parentKey.slice(prefix.length) };
		}
	}
	return null;
};

const loadJob = async (
	queues: readonly JobsQueue[],
	ref: JobRef,
): Promise<{ jobsQueue: JobsQueue; job: JobLike }> => {
	const jobsQueue = findQueue(queues, ref.queue);
	const job = await jobsQueue.queue.getJob(ref.id);
	if (job === undefined || job === null) {
		throw new StudioJobsError(
			"unknown_job",
			`no job "${ref.id}" exists in ${ref.queue}; it may have been removed by retention.`,
		);
	}
	return { jobsQueue, job };
};

export const readJobDetail = async (
	queues: readonly JobsQueue[],
	ref: JobRef,
): Promise<JobDetail> => {
	const { jobsQueue, job } = await loadJob(queues, ref);
	const [state, logs] = await Promise.all([
		job.getState(),
		jobsQueue.queue.getJobLogs(ref.id, 0, 0),
	]);
	const delay = delayOf(job);
	const priority = numberOpt(job, "priority");
	const options: JobDetail["options"] = Object.fromEntries(
		Object.entries(job.opts),
	);
	const attemptsStarted =
		job.attemptsStarted ??
		(state === "active" ? job.attemptsMade + 1 : job.attemptsMade);
	const waitMs =
		job.processedOn === undefined || attemptsStarted > 1
			? null
			: Math.max(
					0,
					job.processedOn - job.timestamp - (numberOpt(job, "delay") ?? 0),
				);
	return {
		...toRunRow(jobsQueue.queue.name, job, normalizeState(state)),
		id: job.id ?? ref.id,
		returnValue: job.returnvalue ?? null,
		stacktrace: job.stacktrace ?? [],
		progress: job.progress ?? null,
		waitMs,
		priority: priority === null || priority === 0 ? null : Math.trunc(priority),
		delayMs: delay > 0 ? Math.trunc(delay) : null,
		backoff: options.backoff ?? null,
		parent: parentOf(queues, job),
		logCount: logs.count,
		options,
	};
};

const LOG_LINES_MAX = 1000;

export const readJobLogs = async (
	queues: readonly JobsQueue[],
	ref: JobRef,
): Promise<JobLogs> => {
	const { jobsQueue } = await loadJob(queues, ref);
	const { logs, count } = await jobsQueue.queue.getJobLogs(
		ref.id,
		0,
		LOG_LINES_MAX - 1,
		false,
	);
	return { logs: [...logs].reverse(), count };
};

const LAST_RUN_SCAN = 200;
const DELAYED_MAX = 200;

type LastRun = NonNullable<RepeatableScheduler["lastRun"]>;

const newestFinishedIds = async (
	queue: JobsQueue["queue"],
	state: "completed" | "failed",
): Promise<string[]> => {
	try {
		const redis = await queue.getBackend().client;
		if (!isRedisLike(redis)) return [];
		return await redis.zrevrangebyscore(
			queue.toKey(state),
			"+inf",
			"-inf",
			"LIMIT",
			0,
			LAST_RUN_SCAN,
		);
	} catch {
		return [];
	}
};

const readLastRun = async (
	queue: JobsQueue["queue"],
	scheduler: { key: string; next?: number | null },
	completedIds: readonly string[],
	failedIds: readonly string[],
): Promise<LastRun | null> => {
	const prefix = `repeat:${scheduler.key}:`;
	const completedId = completedIds.find((id) => id.startsWith(prefix));
	const failedId = failedIds.find((id) => id.startsWith(prefix));
	const [completed, failed] = await Promise.all([
		completedId === undefined ? undefined : queue.getJob(completedId),
		failedId === undefined ? undefined : queue.getJob(failedId),
	]);
	const newest =
		(failed?.finishedOn ?? -1) > (completed?.finishedOn ?? -1)
			? { job: failed, state: "failed" as const }
			: { job: completed, state: "completed" as const };
	const { job, state } = newest;
	if (job === undefined || job.id === undefined) return null;
	if (state === "failed") {
		const pending =
			scheduler.next !== undefined && scheduler.next !== null
				? await queue.getJob(`${prefix}${scheduler.next}`)
				: undefined;
		if (pending === undefined || pending.timestamp > (job.finishedOn ?? 0)) {
			return null;
		}
	}
	return {
		id: job.id,
		state,
		finishedAt: isoOrNull(job.finishedOn),
		durationMs:
			job.finishedOn !== undefined && job.processedOn !== undefined
				? job.finishedOn - job.processedOn
				: null,
	};
};

export const readSchedulers = async (
	queues: readonly JobsQueue[],
): Promise<JobSchedulers> => {
	const perQueue = await Promise.all(
		queues.map(async ({ queue }) => {
			const [schedulers, delayedJobs] = await Promise.all([
				queue.getJobSchedulers(0, -1, true),
				queue.getJobs(["delayed"], 0, DELAYED_MAX - 1, true),
			]);
			const [completedIds, failedIds] =
				schedulers.length === 0
					? [[], []]
					: await Promise.all([
							newestFinishedIds(queue, "completed"),
							newestFinishedIds(queue, "failed"),
						]);
			const lastRuns = await Promise.all(
				schedulers.map((scheduler) =>
					readLastRun(queue, scheduler, completedIds, failedIds),
				),
			);
			const repeatable: RepeatableScheduler[] = schedulers.map(
				(scheduler, index) => ({
					key: scheduler.key,
					name: scheduler.name,
					queue: queue.name,
					every:
						scheduler.every !== undefined && scheduler.every !== null
							? Math.trunc(scheduler.every)
							: null,
					pattern: scheduler.pattern ?? null,
					tz: scheduler.tz ?? null,
					nextRunAt: isoOrNull(scheduler.next ?? undefined),
					lastRun: lastRuns[index] ?? null,
				}),
			);
			const delayed: DelayedJob[] = delayedJobs.flatMap((job) => {
				if (job === undefined || job.repeatJobKey !== undefined) return [];
				if (job.id === undefined || job.id.startsWith("repeat:")) return [];
				const delay = delayOf(job);
				return [
					{
						queue: queue.name,
						id: job.id,
						name: job.name,
						type: typeOf(job.data),
						runAt: iso(runAtOf(job) ?? job.timestamp),
						delayMs: Math.trunc(delay),
					},
				];
			});
			return { repeatable, delayed };
		}),
	);
	return {
		repeatable: perQueue
			.flatMap((entry) => entry.repeatable)
			.sort(
				(a, b) =>
					a.queue.localeCompare(b.queue) || a.name.localeCompare(b.name),
			),
		delayed: perQueue
			.flatMap((entry) => entry.delayed)
			.sort((a, b) => a.runAt.localeCompare(b.runAt))
			.slice(0, DELAYED_MAX),
	};
};

const FIELD_TOKEN = /(?<![^\s])([A-Za-z_][\w.]*):(?:"([^"]*)"|([^\s"]\S*))/g;

const WORD = /"([^"]*)"|[^\s"]+/g;

type RunSearch = {
	words: string[];
	fields: { path: string[]; value: string; text: string }[];
};

export const parseRunSearch = (search: string): RunSearch => {
	const fields: RunSearch["fields"] = [];
	const rest = search.replace(
		FIELD_TOKEN,
		(match: string, field: string, quoted?: string, bare?: string) => {
			fields.push({
				path: field.split("."),
				value: quoted ?? bare ?? "",
				text: match.toLowerCase(),
			});
			return " ";
		},
	);
	const words = [...rest.toLowerCase().matchAll(WORD)].flatMap((found) => {
		const word = found[1] ?? found[0];
		return word.trim() === "" ? [] : [word];
	});
	return { words, fields };
};

const SEARCH_DEPTH_MAX = 32;

const primitiveSchema = z.union([
	z.string(),
	z.number(),
	z.boolean(),
	z.null(),
]);

const primitiveText = (value: unknown): string | null => {
	const parsed = primitiveSchema.safeParse(value);
	return parsed.success ? String(parsed.data) : null;
};

// STRUCTURAL: recursively walks arbitrary BullMQ job payload trees to match a field path.
const resolvePrimitiveAt = (
	node: unknown,
	path: readonly string[],
): string | null => {
	let current: unknown = node;
	for (const segment of path) {
		if (!(current instanceof Object) || current instanceof Function) {
			return null;
		}
		const next = Object.entries(current).find(([key]) => key === segment);
		if (next === undefined) return null;
		current = next[1];
	}
	return primitiveText(current);
};

// STRUCTURAL: recursively searches arbitrary BullMQ job payload trees for a field path match.
export const payloadFieldMatches = (
	data: unknown,
	path: readonly string[],
	value: string,
	depth = 0,
): boolean => {
	if (
		!(data instanceof Object) ||
		data instanceof Function ||
		depth > SEARCH_DEPTH_MAX
	) {
		return false;
	}
	if (!Array.isArray(data) && resolvePrimitiveAt(data, path) === value) {
		return true;
	}
	return Object.values(data).some((child) =>
		payloadFieldMatches(child, path, value, depth + 1),
	);
};

const jobMatchesSearch = (job: JobLike, search: RunSearch): boolean => {
	const label = `${job.id ?? ""}\n${job.name}`.toLowerCase();
	for (const field of search.fields) {
		if (
			!payloadFieldMatches(job.data, field.path, field.value) &&
			!label.includes(field.text)
		) {
			return false;
		}
	}
	if (search.words.length === 0) return true;
	let payload = "";
	try {
		payload = JSON.stringify(job.data) ?? "";
	} catch {
		payload = "";
	}
	const haystack =
		`${label}\n${job.failedReason ?? ""}\n${payload}`.toLowerCase();
	return search.words.every((word) => haystack.includes(word));
};

const LIST_KEYS: Partial<Record<JobListState, string>> = {
	waiting: "wait",
	paused: "paused",
	active: "active",
};

const SCORED: Partial<Record<JobListState, true>> = {
	completed: true,
	failed: true,
};

const MONOTONE: Partial<Record<JobListState, true>> = {
	completed: true,
	failed: true,
	active: true,
};

const zsetPositionSchema = z.object({
	s: z.string().regex(/^(?:[+-]?inf|[+-]?\d+(?:\.\d+)?(?:e[+-]?\d+)?)$/i),
	n: z.number().int().min(0),
});
const listPositionSchema = z.object({
	o: z.number().int().min(0),
	a: z.string().optional(),
});
const positionSchema = z.union([zsetPositionSchema, listPositionSchema]);
type ZsetPosition = z.infer<typeof zsetPositionSchema>;
type ListPosition = z.infer<typeof listPositionSchema>;
type Position = z.infer<typeof positionSchema>;

const cursorSchema = z.object({
	v: z.literal(1),
	s: z.array(
		z.tuple([z.string(), jobListStateSchema, positionSchema.nullable()]),
	),
});
type Cursor = z.infer<typeof cursorSchema>;

const encodeCursor = (cursor: Cursor): string => {
	const bytes = new TextEncoder().encode(JSON.stringify(cursor));
	let binary = "";
	for (const byte of bytes) binary += String.fromCharCode(byte);
	return btoa(binary)
		.replace(/\+/g, "-")
		.replace(/\//g, "_")
		.replace(/=+$/, "");
};

const INVALID_CURSOR =
	"cursor: not a cursor this connector issued; reload the list from its first page.";

const decodeCursor = (text: string): Cursor => {
	let cursor: Cursor;
	try {
		const binary = atob(text.replace(/-/g, "+").replace(/_/g, "/"));
		const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
		cursor = cursorSchema.parse(JSON.parse(new TextDecoder().decode(bytes)));
	} catch {
		throw new StudioJobsError("invalid_query", INVALID_CURSOR);
	}
	for (const [, state, position] of cursor.s) {
		if (
			position !== null &&
			(LIST_KEYS[state] !== undefined) !== "o" in position
		) {
			throw new StudioJobsError("invalid_query", INVALID_CURSOR);
		}
	}
	return cursor;
};

interface PagingRedis extends RedisLike {
	lrange(key: string, start: number, stop: number): Promise<string[]>;
	lpos(key: string, element: string): Promise<number | null>;
	hmget(key: string, ...fields: string[]): Promise<(string | null)[]>;
}

const isPagingRedis = (client: unknown): client is PagingRedis =>
	isRedisLike(client) &&
	"lrange" in client &&
	client.lrange instanceof Function &&
	"lpos" in client &&
	client.lpos instanceof Function &&
	"hmget" in client &&
	client.hmget instanceof Function;

type Entry = { id: string; key: number; after: Position };

type Stream = {
	jobsQueue: JobsQueue;
	state: JobListState;
	redis: PagingRedis;
	next: Position;
	consumed: Position;
	buffer: Entry[];
	done: boolean;
	closed: boolean;
	held: boolean;
};

type StreamRead = { entries: Entry[]; next: Position; done: boolean };

const hashKeys = async (
	stream: Stream,
	ids: readonly string[],
): Promise<(number | null)[]> => {
	const hashes = await Promise.all(
		ids.map((id) =>
			stream.redis.hmget(
				stream.jobsQueue.queue.toKey(id),
				"timestamp",
				"processedOn",
			),
		),
	);
	return hashes.map(([timestamp, processedOn]) => {
		const raw =
			stream.state === "active" ? (processedOn ?? timestamp) : timestamp;
		const key = raw === null || raw === undefined ? Number.NaN : Number(raw);
		return Number.isFinite(key) ? key : null;
	});
};

const readZset = async (
	stream: Stream,
	position: ZsetPosition,
	count: number,
	min: string,
): Promise<StreamRead> => {
	const flat = await stream.redis.zrevrangebyscore(
		stream.jobsQueue.queue.toKey(stream.state),
		position.s,
		min,
		"WITHSCORES",
		"LIMIT",
		position.n,
		count,
	);
	const ids: string[] = [];
	const scores: string[] = [];
	for (let index = 0; index + 1 < flat.length; index += 2) {
		ids.push(flat[index] ?? "");
		scores.push(flat[index + 1] ?? "");
	}
	const keys =
		SCORED[stream.state] === true
			? scores.map(Number)
			: await hashKeys(stream, ids);
	let score = position.s;
	let n = position.n;
	let next: Position = position;
	const entries: Entry[] = [];
	for (const [index, id] of ids.entries()) {
		const at = scores[index] ?? "";
		if (at === score) n += 1;
		else {
			score = at;
			n = 1;
		}
		next = { s: score, n };
		const key = keys[index];
		if (key !== null && key !== undefined) {
			entries.push({ id, key, after: next });
		}
	}
	return { entries, next, done: ids.length < count };
};

const readList = async (
	stream: Stream,
	type: string,
	position: ListPosition,
	count: number,
): Promise<StreamRead> => {
	const listKey = stream.jobsQueue.queue.toKey(type);
	const found =
		position.a === undefined
			? null
			: await stream.redis.lpos(listKey, position.a);
	const offset = found === null ? position.o : found + 1;
	const ids = await stream.redis.lrange(listKey, offset, offset + count - 1);
	const keys = await hashKeys(stream, ids);
	const entries: Entry[] = [];
	for (const [index, id] of ids.entries()) {
		const key = keys[index];
		if (key !== null && key !== undefined) {
			entries.push({ id, key, after: { o: offset + index + 1, a: id } });
		}
	}
	const last = ids.at(-1);
	return {
		entries,
		next: last === undefined ? position : { o: offset + ids.length, a: last },
		done: ids.length < count,
	};
};

const parseInstant = (text: string, field: "from" | "to"): number => {
	const ms = /^\d+$/.test(text) ? Number(text) : Date.parse(text);
	if (!Number.isFinite(ms)) {
		throw new StudioJobsError(
			"invalid_query",
			`${field}: expected an ISO timestamp or epoch milliseconds, got "${text}".`,
		);
	}
	return ms;
};

const SCAN_BUDGET = 1000;
const FILTERED_CHUNK = 200;

const sourceId = (queue: string, state: JobListState): string =>
	JSON.stringify([queue, state]);

export const listRuns = async (
	queues: readonly JobsQueue[],
	query: RunListQuery,
): Promise<RunList> => {
	const scope =
		query.queue === undefined ? queues : [findQueue(queues, query.queue)];
	const states = query.state === undefined ? JOB_LIST_STATES : [query.state];
	const search =
		query.search === undefined || query.search === ""
			? null
			: parseRunSearch(query.search);
	const filter = {
		search:
			search === null ||
			(search.words.length === 0 && search.fields.length === 0)
				? null
				: search,
		from: query.from === undefined ? null : parseInstant(query.from, "from"),
		to: query.to === undefined ? null : parseInstant(query.to, "to"),
	};
	const filtered =
		filter.search !== null || filter.from !== null || filter.to !== null;

	const resume = new Map<string, Position | null>();
	const finished: Cursor["s"] = [];
	if (query.cursor !== undefined) {
		for (const entry of decodeCursor(query.cursor).s) {
			resume.set(sourceId(entry[0], entry[1]), entry[2]);
			if (entry[2] === null) finished.push(entry);
		}
	}

	const streams: Stream[] = [];
	for (const jobsQueue of scope) {
		const redis = await jobsQueue.queue.getBackend().client;
		if (!isPagingRedis(redis)) {
			throw new StudioJobsError(
				"jobs_unavailable",
				`${jobsQueue.queue.name} exposes no Redis client Studio can page through.`,
			);
		}
		for (const state of states) {
			const resumed = resume.get(sourceId(jobsQueue.queue.name, state));
			if (resumed === null) continue;
			const start: Position =
				resumed ??
				(LIST_KEYS[state] !== undefined
					? { o: 0 }
					: {
							s:
								SCORED[state] === true && filter.to !== null
									? String(filter.to)
									: "+inf",
							n: 0,
						});
			streams.push({
				jobsQueue,
				state,
				redis,
				next: start,
				consumed: start,
				buffer: [],
				done: false,
				closed: false,
				held: false,
			});
		}
	}

	const chunk = filtered ? FILTERED_CHUNK : query.limit;
	const refill = async (stream: Stream): Promise<void> => {
		const position = stream.next;
		const read =
			"o" in position
				? await readList(stream, LIST_KEYS[stream.state] ?? "", position, chunk)
				: await readZset(
						stream,
						position,
						chunk,
						SCORED[stream.state] === true && filter.from !== null
							? String(filter.from)
							: "-inf",
					);
		stream.buffer = read.entries;
		stream.next = read.next;
		stream.done = read.done;
	};

	const rows: RunRow[] = [];
	let scanned = 0;
	while (rows.length < query.limit && !(filtered && scanned >= SCAN_BUDGET)) {
		await Promise.all(
			streams.flatMap((stream) =>
				!stream.closed && !stream.done && stream.buffer.length === 0
					? [refill(stream)]
					: [],
			),
		);
		const room = filtered ? FILTERED_CHUNK : query.limit - rows.length;
		const batch: {
			stream: Stream;
			entry: Entry;
			step: "row" | "skip" | "close";
		}[] = [];
		while (
			batch.length < room &&
			!(filtered && scanned + batch.length >= SCAN_BUDGET)
		) {
			let best: Stream | undefined;
			let bestHead: Entry | undefined;
			for (const stream of streams) {
				const head = stream.buffer[0];
				if (stream.closed || head === undefined) continue;
				if (
					best === undefined ||
					bestHead === undefined ||
					head.key > bestHead.key ||
					(head.key === bestHead.key &&
						(stream.jobsQueue.queue.name.localeCompare(
							best.jobsQueue.queue.name,
						) || bestHead.id.localeCompare(head.id)) < 0)
				) {
					best = stream;
					bestHead = head;
				}
			}
			if (best === undefined || bestHead === undefined) break;
			best.buffer.shift();
			if (filter.from !== null && bestHead.key < filter.from) {
				if (MONOTONE[best.state] === true) {
					best.buffer = [];
					batch.push({ stream: best, entry: bestHead, step: "close" });
					continue;
				}
				batch.push({ stream: best, entry: bestHead, step: "skip" });
			} else if (filter.to !== null && bestHead.key > filter.to) {
				batch.push({ stream: best, entry: bestHead, step: "skip" });
			} else {
				batch.push({ stream: best, entry: bestHead, step: "row" });
			}
			if (best.buffer.length === 0 && !best.done) break;
		}
		if (
			batch.length === 0 &&
			streams.every(
				(stream) =>
					stream.closed || (stream.done && stream.buffer.length === 0),
			)
		) {
			break;
		}

		const jobs = await Promise.all(
			batch.map(({ stream, entry, step }) =>
				step === "row" ? stream.jobsQueue.queue.getJob(entry.id) : undefined,
			),
		);
		for (const [index, { stream, entry, step }] of batch.entries()) {
			if (rows.length === query.limit) {
				stream.held = true;
				continue;
			}
			if (step === "close") {
				stream.closed = true;
				continue;
			}
			stream.consumed = entry.after;
			scanned += 1;
			if (step === "skip") continue;
			const job = jobs[index];
			if (job === undefined || job.id === undefined) continue;
			if (filter.search !== null && !jobMatchesSearch(job, filter.search)) {
				continue;
			}
			rows.push(toRunRow(stream.jobsQueue.queue.name, job, stream.state));
		}
	}

	const positions: Cursor["s"] = [...finished];
	let hasMore = false;
	for (const stream of streams) {
		const position = stream.closed
			? null
			: stream.held || stream.buffer.length > 0
				? stream.consumed
				: stream.done
					? null
					: stream.next;
		if (position !== null) hasMore = true;
		positions.push([stream.jobsQueue.queue.name, stream.state, position]);
	}

	return {
		data: rows,
		hasMore,
		nextCursor: hasMore ? encodeCursor({ v: 1, s: positions }) : null,
	};
};
