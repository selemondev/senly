// Adapted from Workbench (github.com/pontusab/workbench), MIT © 2026 Pontus Abrahamsson.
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
	typeof ms === "number" && ms > 0 ? iso(ms) : null;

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

/** Long enough that the overview's 5s poll reuses a count; short enough that a started worker shows up promptly. */
const WORKERS_TTL_MS = 10_000;
const workerCounts = new WeakMap<
	JobsQueue["queue"],
	{ at: number; count: Promise<number | null> }
>();

// `getWorkersCount` runs `CLIENT LIST`, which scans every Redis connection and which managed Redis often refuses.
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

const typeOf = (data: unknown): string | null =>
	typeof data === "object" &&
	data !== null &&
	"type" in data &&
	typeof data.type === "string"
		? data.type
		: null;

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
});

const numberOpt = (job: JobLike, key: string): number | null => {
	const value = Object.entries(job.opts).find(([name]) => name === key)?.[1];
	return typeof value === "number" && Number.isFinite(value) ? value : null;
};

const delayOf = (job: JobLike): number =>
	job.delay ?? numberOpt(job, "delay") ?? 0;

// A retry's backoff resets `delay` but not `timestamp`, so a retried job counts from its last attempt.
const runAtOf = (job: JobLike): number | null => {
	const delay = delayOf(job);
	if (delay <= 0) return null;
	const base =
		job.attemptsMade > 0 && job.processedOn !== undefined
			? job.processedOn
			: job.timestamp;
	return base + delay;
};

// `bull:<queue>` names the parent's queue; the prefix is the queue's own, read off `toKey`.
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
	const runAt = runAtOf(job);
	const priority = numberOpt(job, "priority");
	const options: Record<string, unknown> = Object.fromEntries(
		Object.entries(job.opts),
	);
	// `processedOn` stamps the latest attempt, so a wait is known only for the first one.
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
		data: job.data,
		returnValue: job.returnvalue ?? null,
		stacktrace: job.stacktrace ?? [],
		maxAttempts: numberOpt(job, "attempts"),
		progress: job.progress ?? null,
		runAt: runAt === null ? null : iso(runAt),
		waitMs,
		priority: priority === null || priority === 0 ? null : Math.trunc(priority),
		delayMs: delay > 0 ? Math.trunc(delay) : null,
		backoff: options.backoff ?? null,
		repeatJobKey: job.repeatJobKey ?? null,
		parent: parentOf(queues, job),
		logCount: logs.count,
		options,
	};
};

/** Newest 1000 lines, oldest first. */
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

/** How deep each finished set is read for scheduler ids; Senly keeps 100 failures per queue. */
const LAST_RUN_SCAN = 200;
const DELAYED_MAX = 200;

type LastRun = NonNullable<RepeatableScheduler["lastRun"]>;

/** Newest-first ids of a finished set, read from the sorted set alone; empty when the client cannot. */
const newestFinishedIds = async (
	queue: JobsQueue["queue"],
	state: "completed" | "failed",
): Promise<string[]> => {
	try {
		const redis = await queue.client;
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

/**
 * The scheduler's newest kept run. Senly removes completed runs, so an old kept failure may predate later successes:
 * a failure counts only when the scheduler's pending job (`repeat:<key>:<next>`, created as that run started) is no
 * newer than the failure, otherwise the last run is unknown.
 */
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
			typeof scheduler.next === "number"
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
						typeof scheduler.every === "number"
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
				// Scheduler-made ids carry `repeat:` even on BullMQ releases that drop `repeatJobKey`.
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

// ── Run search ────────────────────────────────────────────────────────────

/** Mirrors the shell's search chips: `field:value`, `field:"quoted value"`, dotted fields allowed. */
const FIELD_TOKEN = /(?<![^\s])([A-Za-z_][\w.]*):(?:"([^"]*)"|([^\s"]\S*))/g;

// A quoted phrase is one word; a stray quote is dropped.
const WORD = /"([^"]*)"|[^\s"]+/g;

type RunSearch = {
	words: string[];
	/** `text` is the whole token, lowercased: a pasted id such as `repeat:poll:17…` also matches as text. */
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

const primitiveText = (value: unknown): string | null => {
	if (value === null) return "null";
	if (
		typeof value === "string" ||
		typeof value === "number" ||
		typeof value === "boolean"
	) {
		return String(value);
	}
	return null;
};

const resolvePath = (node: unknown, path: readonly string[]): unknown => {
	let current = node;
	for (const segment of path) {
		if (typeof current !== "object" || current === null) return undefined;
		const next = Object.entries(current).find(([key]) => key === segment);
		if (next === undefined) return undefined;
		current = next[1];
	}
	return current;
};

/** True when the path, starting at any object inside `data`, leads to a primitive equal to `value`. */
export const payloadFieldMatches = (
	data: unknown,
	path: readonly string[],
	value: string,
	depth = 0,
): boolean => {
	if (typeof data !== "object" || data === null || depth > SEARCH_DEPTH_MAX) {
		return false;
	}
	if (
		!Array.isArray(data) &&
		primitiveText(resolvePath(data, path)) === value
	) {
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

// ── Run paging ────────────────────────────────────────────────────────────

/*
 * One stream per queue and state, read as job ids plus their sort key; the streams merge on that key and only the
 * jobs that can make the page are loaded. Sorted sets resume from a score watermark, so jobs finishing between
 * pages neither shift nor repeat rows. Lists (wait, paused, active) resume after the last job read, found again
 * with LPOS when jobs were pushed or removed above it.
 */
const LIST_KEYS: Partial<Record<JobListState, string>> = {
	waiting: "wait",
	paused: "paused",
	active: "active",
};

// A finished set's score is the job's finishedOn, so it sorts without reading the job.
const SCORED: Partial<Record<JobListState, true>> = {
	completed: true,
	failed: true,
};

// Read in order, these streams hold ever older keys, so passing the window's start ends them. Waiting and paused
// lists do not: promoted and retried jobs return to their head with their original timestamp.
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
	/** `[queue, state, position]`; a `null` position marks a finished source. */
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

/** ioredis, as far as paging needs it. */
interface PagingRedis extends RedisLike {
	lrange(key: string, start: number, stop: number): Promise<string[]>;
	lpos(key: string, element: string): Promise<number | null>;
	hmget(key: string, ...fields: string[]): Promise<(string | null)[]>;
}

const isPagingRedis = (client: unknown): client is PagingRedis => {
	const redis = client as Partial<PagingRedis> | null;
	return (
		isRedisLike(client) &&
		typeof redis?.lrange === "function" &&
		typeof redis.lpos === "function" &&
		typeof redis.hmget === "function"
	);
};

type Entry = { id: string; key: number; after: Position };

type Stream = {
	jobsQueue: JobsQueue;
	state: JobListState;
	redis: PagingRedis;
	/** Where the next read starts. */
	next: Position;
	/** Every entry before it has been consumed. */
	consumed: Position;
	buffer: Entry[];
	/** Nothing lies beyond `next`. */
	done: boolean;
	/** Passed the window's start: nothing older can match. */
	closed: boolean;
	/** Holds entries taken into a batch the page filled before reaching. */
	held: boolean;
};

type StreamRead = { entries: Entry[]; next: Position; done: boolean };

/** Outside the finished sets a job sorts by when it started (active) or was added; `null` once its hash is gone. */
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

/** Entries one page may consume across every stream when a filter is set; the cursor resumes where it stopped. */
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
		const redis = await jobsQueue.queue.client;
		if (!isPagingRedis(redis)) {
			throw new StudioJobsError(
				"jobs_unavailable",
				`${jobsQueue.queue.name} exposes no Redis client Studio can page through.`,
			);
		}
		for (const state of states) {
			const resumed = resume.get(sourceId(jobsQueue.queue.name, state));
			if (resumed === null) continue;
			// Finished sets need nothing newer than `to`, so they start at its score.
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
		// Entries leave the streams in merge order until one runs dry: its next read may outrank the others' heads.
		// Out-of-range entries ride in the batch too, so a page that fills first holds them with the rows before them.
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
				// Newest first; equal keys order by queue, then id, so a page boundary between them is stable.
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

	// Sources the cursor already finished stay finished.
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
