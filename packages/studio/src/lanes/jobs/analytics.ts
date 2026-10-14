// Adapted from Workbench (github.com/pontusab/workbench), MIT © 2026 Pontus Abrahamsson.
/**
 * Activity, metrics and error groups for each queue's window. Finished counts are exact `ZCOUNT`s per bucket;
 * run times, waits, error groups and job lists read the newest `JOBS_SAMPLE_CAP` jobs per queue and state, and
 * `sampled` reports when a window held more than that.
 */
import { createHash } from "node:crypto";

import type {
	HourlyBucket,
	JobErrorGroup,
	JobErrors,
	JobListState,
	JobRef,
	JobsActivity,
	JobsMetrics,
} from "./contract";
import { JOBS_SAMPLE_CAP } from "./contract";
import type { JobLike, JobsQueue, QueueLike } from "./queue-like";
import { isRedisLike } from "./queue-like";

const HOUR_MS = 3_600_000;
const HOURS = 24;
const ACTIVITY_BUCKET_MS = 4 * HOUR_MS;
const ACTIVITY_BUCKETS = 42;
const GET_JOB_BATCH = 50;
const TOP_LIMIT = 10;
const MESSAGE_MAX = 500;

type FinishedState = "completed" | "failed";

interface HourlyCount {
	completed: number;
	failed: number;
}

/** Epoch milliseconds, both ends inclusive. */
interface TimeRange {
	from: number;
	to: number;
}

/** Equal-width buckets ending with the one that holds `now`, each starting on a multiple of `size` since the epoch. */
interface Window extends TimeRange {
	size: number;
	count: number;
}

const windowOf = (now: Date, size: number, count: number): Window => {
	const to = now.getTime();
	const from = Math.floor(to / size) * size - (count - 1) * size;
	return { from, to, size, count };
};

const bucketIndex = (window: Window, time: number): number => {
	if (time < window.from || time > window.to) return -1;
	return Math.min(
		Math.floor((time - window.from) / window.size),
		window.count - 1,
	);
};

const bucketStarts = (window: Window): string[] =>
	Array.from({ length: window.count }, (_, index) =>
		new Date(window.from + index * window.size).toISOString(),
	);

/** Nearest-rank percentile (`p` in 0–100) of unsorted values; `null` when there are none. */
export const percentile = (
	values: readonly number[],
	p: number,
): number | null =>
	percentileOfSorted(
		[...values].sort((a, b) => a - b),
		p,
	);

const percentileOfSorted = (
	sorted: readonly number[],
	p: number,
): number | null => {
	if (sorted.length === 0) return null;
	const rank = Math.ceil((Math.min(Math.max(p, 0), 100) / 100) * sorted.length);
	return sorted[Math.max(rank, 1) - 1] ?? null;
};

const average = (values: readonly number[]): number | null =>
	values.length === 0
		? null
		: values.reduce((sum, value) => sum + value, 0) / values.length;

const ERROR_NAME = /^([A-Za-z_$][\w$]*)(?:\s\[[^\]]*\])?(?::|$)/;
const THROWN_NAME = /^([A-Za-z_$][\w$]*(?:Error|Exception))(?:\s\[[^\]]*\])?:/;

/**
 * The class from the newest stack's first line (`TypeError: …`, `Error [ERR_X]: …`); without a stack, a
 * `SomethingError: …` prefix on the reason; else `Error`.
 */
export const errorClassOf = (
	stacktrace: readonly string[] | null | undefined,
	failedReason: string | null | undefined,
): string => {
	const stack = stacktrace?.findLast((entry) => entry.trim() !== "");
	if (stack) {
		const match = ERROR_NAME.exec(stack.trimStart().split("\n", 1)[0] ?? "");
		if (match?.[1]) return match[1];
	}
	const thrown = THROWN_NAME.exec(failedReason?.trimStart() ?? "");
	return thrown?.[1] ?? "Error";
};

const URL_PATTERN = /\b[a-z][a-z0-9+.-]*:\/\/[^\s"'`<>]+/gi;
// Single quotes only count when they do not sit inside a word, so "can't" stays.
const QUOTED_PATTERN =
	/"(?:[^"\\\n]|\\.)*"|`[^`\n]*`|(?<![\w'])'[^'\n]*'(?![\w'])/g;
// Prefixed ids (`inv_123`, `cus_<uuid>`, `sub_sched_9f…`): the last segment must hold a digit, so `user_id` stays.
const PREFIXED_ID_PATTERN =
	/\b([a-z][a-z0-9]{0,15}(?:_[a-z][a-z0-9]{0,15})*)_(?=[A-Za-z0-9-]*\d)[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*\b/g;
const UUID_PATTERN =
	/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;
const HEX_PATTERN = /\b(?:0x[0-9a-f]+|(?=[0-9a-f]*\d)[0-9a-f]{8,})\b/gi;
// A unit may follow (`30000ms`), but a number inside a word (`base64`, `v2`) stays.
const NUMBER_PATTERN = /(?<![\w.])\d+(?:\.\d+)*(?!\d)(?!\.\d)/g;
// An HTTP status stays: a 404 and a 503 are different failures with different fixes.
const STATUS_CONTEXT =
	/(?:\bHTTP(?:\/\d(?:\.\d)?)?|\bstatus(?:\s+code)?|\bcode)\s*[:=]?\s*$/i;
const HTTP_VERSION_CONTEXT = /\bHTTP\/$/i;
// A status line inside a response body (`502 Bad Gateway`) also keeps its status.
const STATUS_PHRASE =
	/^ (?:Bad Request|Unauthorized|Payment Required|Forbidden|Not Found|Method Not Allowed|Request Time-?out|Conflict|Gone|Precondition Failed|(?:Content|Payload) Too Large|Unprocessable (?:Entity|Content)|Too Many Requests|Internal Server Error|Not Implemented|Bad Gateway|Service (?:Temporarily )?Unavailable|Gateway Time-?out)\b/i;
// An HTML error page (a proxy's 502) reads as its text: the tags carry nothing that tells failures apart.
const HTML_DOCUMENT = /<(?:!doctype|html|head|body)\b/i;
const HTML_TAG = /<\/?[a-z!][^<>]*>/gi;

/** The message with markup, urls, quoted values, ids, uuids, hex and numbers replaced, so recurring failures match. */
export const maskMessage = (message: string): string =>
	(HTML_DOCUMENT.test(message) ? message.replace(HTML_TAG, " ") : message)
		.replace(/\s+/g, " ")
		.trim()
		.slice(0, MESSAGE_MAX)
		.replace(URL_PATTERN, "<url>")
		.replace(QUOTED_PATTERN, (match) => `${match[0]}…${match[0]}`)
		.replace(PREFIXED_ID_PATTERN, (_match, prefix: string) => `${prefix}_<id>`)
		.replace(UUID_PATTERN, "<uuid>")
		.replace(HEX_PATTERN, "<hex>")
		.replace(NUMBER_PATTERN, (match, offset: number, whole: string) => {
			const before = whole.slice(Math.max(0, offset - 24), offset);
			if (HTTP_VERSION_CONTEXT.test(before)) return match;
			if (
				/^[1-5]\d\d$/.test(match) &&
				(STATUS_CONTEXT.test(before) ||
					STATUS_PHRASE.test(whole.slice(offset + match.length)))
			)
				return match;
			return "<n>";
		});

/** Stable id of an error group; `maskedMessage` is `maskMessage`'s output. */
export const fingerprint = (
	errorClass: string,
	maskedMessage: string,
): string =>
	createHash("sha1")
		.update(`${errorClass}\n${maskedMessage}`)
		.digest("hex")
		.slice(0, 16);

/** The newest finished jobs in the range through `getJobs`, for clients whose sorted-set read fails. */
const fallbackJobs = async (
	queue: QueueLike,
	state: FinishedState,
	range: TimeRange,
): Promise<{ jobs: JobLike[]; capped: boolean }> => {
	// One job past the cap tells a window the cap cut short from one that holds exactly the cap.
	const jobs = await queue.getJobs([state], 0, JOBS_SAMPLE_CAP, false);
	const within = jobs.filter(
		(job): job is JobLike =>
			job !== undefined &&
			job.finishedOn !== undefined &&
			job.finishedOn >= range.from &&
			job.finishedOn <= range.to,
	);
	const oldest = jobs.at(-1)?.finishedOn;
	return {
		jobs: within.slice(0, JOBS_SAMPLE_CAP),
		capped:
			jobs.length > JOBS_SAMPLE_CAP &&
			oldest !== undefined &&
			oldest >= range.from,
	};
};

/**
 * `ZREVRANGEBYSCORE` on the state's sorted set, newest first, one entry past the cap so a caller can tell a cut
 * window; `null` when the client lacks it or the read fails.
 */
const readSortedSet = async (
	queue: QueueLike,
	state: FinishedState,
	range: TimeRange,
	withScores: boolean,
): Promise<string[] | null> => {
	try {
		const redis = await queue.client;
		if (!isRedisLike(redis)) return null;
		return await redis.zrevrangebyscore(
			queue.toKey(state),
			range.to,
			range.from,
			...(withScores ? ["WITHSCORES"] : []),
			"LIMIT",
			0,
			JOBS_SAMPLE_CAP + 1,
		);
	} catch {
		return null;
	}
};

/** Finish times of the newest jobs in the window, read as sorted-set scores without loading the jobs. */
const sampleTimes = async (
	queue: QueueLike,
	state: FinishedState,
	window: Window,
): Promise<{ times: number[]; capped: boolean }> => {
	const reply = await readSortedSet(queue, state, window, true);
	if (reply === null) {
		const { jobs, capped } = await fallbackJobs(queue, state, window);
		return { times: jobs.map((job) => job.finishedOn ?? 0), capped };
	}
	const times: number[] = [];
	for (let index = 1; index < reply.length; index += 2)
		times.push(Number(reply[index]));
	return {
		times: times.slice(0, JOBS_SAMPLE_CAP),
		capped: times.length > JOBS_SAMPLE_CAP,
	};
};

/** The newest finished jobs in the range: ids from the state's sorted set, then the jobs in batches. */
export const sampleJobs = async (
	queue: QueueLike,
	state: FinishedState,
	range: TimeRange,
): Promise<{ jobs: JobLike[]; capped: boolean }> => {
	const reply = await readSortedSet(queue, state, range, false);
	if (reply === null) return fallbackJobs(queue, state, range);
	const ids = reply.slice(0, JOBS_SAMPLE_CAP);
	const jobs: JobLike[] = [];
	for (let start = 0; start < ids.length; start += GET_JOB_BATCH) {
		const batch = await Promise.all(
			ids.slice(start, start + GET_JOB_BATCH).map((id) => queue.getJob(id)),
		);
		// A job removed between the two reads is simply absent.
		for (const job of batch) if (job?.finishedOn !== undefined) jobs.push(job);
	}
	return { jobs, capped: reply.length > JOBS_SAMPLE_CAP };
};

/** ioredis's pipeline, as far as exact bucket counts need it. */
interface CountingPipeline {
	zcount(key: string, min: number | string, max: number | string): unknown;
	exec(): Promise<[Error | null, unknown][] | null>;
}

interface CountingRedis {
	pipeline(): CountingPipeline;
}

const isCountingRedis = (client: unknown): client is CountingRedis =>
	typeof (client as Partial<CountingRedis> | null)?.pipeline === "function";

const FINISHED_STATES: readonly FinishedState[] = ["completed", "failed"];

/** Every bucket's completed and failed count in one round trip; `null` when the client cannot pipeline or a count fails. */
const countExact = async (
	queue: QueueLike,
	window: Window,
): Promise<HourlyCount[] | null> => {
	try {
		const redis = await queue.client;
		if (!isCountingRedis(redis)) return null;
		const pipeline = redis.pipeline();
		for (const state of FINISHED_STATES) {
			for (let index = 0; index < window.count; index += 1) {
				const start = window.from + index * window.size;
				pipeline.zcount(
					queue.toKey(state),
					start,
					index === window.count - 1 ? window.to : `(${start + window.size}`,
				);
			}
		}
		const replies = await pipeline.exec();
		if (replies?.length !== FINISHED_STATES.length * window.count) return null;
		const counts: number[] = [];
		for (const [error, value] of replies) {
			const count = Number(value);
			if (error !== null || !Number.isInteger(count)) return null;
			counts.push(count);
		}
		return Array.from({ length: window.count }, (_, index) => ({
			completed: counts[index] ?? 0,
			failed: counts[window.count + index] ?? 0,
		}));
	} catch {
		return null;
	}
};

interface CountedQueue {
	name: string;
	buckets: HourlyCount[];
	capped: boolean;
}

/** Exact counts per bucket; a client without a pipeline falls back to the sampled finish times. */
const countFinished = async (
	queues: readonly JobsQueue[],
	window: Window,
): Promise<CountedQueue[]> =>
	Promise.all(
		queues.map(async ({ queue }) => {
			const exact = await countExact(queue, window);
			if (exact !== null)
				return { name: queue.name, buckets: exact, capped: false };
			const [completed, failed] = await Promise.all([
				sampleTimes(queue, "completed", window),
				sampleTimes(queue, "failed", window),
			]);
			const buckets = Array.from({ length: window.count }, () => ({
				completed: 0,
				failed: 0,
			}));
			for (const time of completed.times) {
				const bucket = buckets[bucketIndex(window, time)];
				if (bucket) bucket.completed += 1;
			}
			for (const time of failed.times) {
				const bucket = buckets[bucketIndex(window, time)];
				if (bucket) bucket.failed += 1;
			}
			return {
				name: queue.name,
				buckets,
				capped: completed.capped || failed.capped,
			};
		}),
	);

/** Finished counts per queue name in the 24 hourly buckets ending now, oldest first. */
export const readHourly = async (
	queues: readonly JobsQueue[],
	now: Date,
): Promise<Map<string, HourlyCount[]>> => {
	const counted = await countFinished(queues, windowOf(now, HOUR_MS, HOURS));
	return new Map(counted.map(({ name, buckets }) => [name, buckets]));
};

/** `queues` is already narrowed to the requested queue; `state` zeroes the other finished series. */
export const readActivity = async (
	queues: readonly JobsQueue[],
	now: Date,
	state?: JobListState,
): Promise<JobsActivity> => {
	const window = windowOf(now, ACTIVITY_BUCKET_MS, ACTIVITY_BUCKETS);
	const counted = await countFinished(queues, window);
	const keepCompleted = state !== "failed";
	const keepFailed = state !== "completed";
	const buckets = bucketStarts(window).map((start, index) => {
		let completed = 0;
		let failed = 0;
		for (const queue of counted) {
			if (keepCompleted) completed += queue.buckets[index]?.completed ?? 0;
			if (keepFailed) failed += queue.buckets[index]?.failed ?? 0;
		}
		return { start, completed, failed };
	});
	return {
		from: new Date(window.from).toISOString(),
		to: new Date(window.to).toISOString(),
		bucketMs: window.size,
		buckets,
		sampled: counted.some((queue) => queue.capped),
	};
};

interface Finished {
	queue: string;
	id: string;
	finishedOn: number;
	job: JobLike;
	failed: boolean;
	durationMs: number | null;
	waitMs: number | null;
}

const toFinished = (
	queue: string,
	job: JobLike,
	failed: boolean,
): Finished | null => {
	const { id, finishedOn, processedOn } = job;
	if (id === undefined || finishedOn === undefined) return null;
	const duration = processedOn === undefined ? null : finishedOn - processedOn;
	// `processedOn` marks the last attempt's start, so a retried job's wait would include its earlier attempts
	// and backoff; a delayed job only starts waiting once its delay ends.
	const ranOnce = (job.attemptsStarted ?? job.attemptsMade) <= 1;
	// BullMQ parses a missing `delay` field as NaN.
	const delay = Number.isFinite(job.delay) ? (job.delay ?? 0) : 0;
	const wait =
		processedOn === undefined || !ranOnce
			? null
			: processedOn - job.timestamp - delay;
	return {
		queue,
		id,
		finishedOn,
		job,
		failed,
		durationMs: duration !== null && duration >= 0 ? duration : null,
		waitMs: wait !== null && wait >= 0 ? wait : null,
	};
};

interface Sample {
	finished: Finished[];
	sampled: boolean;
	/** Per queue cut by the cap, the oldest finish time from which every state's sample is complete. */
	coveredFrom: Map<string, number>;
}

const sampleFinished = async (
	queues: readonly JobsQueue[],
	window: Window,
	states: readonly FinishedState[],
): Promise<Sample> => {
	const reads = await Promise.all(
		queues.flatMap(({ queue }) =>
			states.map(async (state) => {
				const { jobs, capped } = await sampleJobs(queue, state, window);
				const finished = jobs
					.map((job) => toFinished(queue.name, job, state === "failed"))
					.filter((entry): entry is Finished => entry !== null);
				return { queue: queue.name, finished, capped };
			}),
		),
	);
	const coveredFrom = new Map<string, number>();
	for (const read of reads) {
		if (!read.capped || read.finished.length === 0) continue;
		const oldest = Math.min(...read.finished.map((entry) => entry.finishedOn));
		coveredFrom.set(
			read.queue,
			Math.max(coveredFrom.get(read.queue) ?? oldest, oldest),
		);
	}
	return {
		finished: reads.flatMap((read) => read.finished),
		sampled: reads.some((read) => read.capped),
		coveredFrom,
	};
};

const sortedValues = (
	finished: readonly Finished[],
	pick: (entry: Finished) => number | null,
): number[] => {
	const values: number[] = [];
	for (const entry of finished) {
		const value = pick(entry);
		if (value !== null) values.push(value);
	}
	return values.sort((a, b) => a - b);
};

const refOf = (entry: Finished): JobRef => ({
	queue: entry.queue,
	id: entry.id,
});

/** Counts are exact; durations, waits and job lists come from the sample, failed jobs included: a job that times out is a slow job. */
export const readMetrics = async (
	queues: readonly JobsQueue[],
	now: Date,
): Promise<JobsMetrics> => {
	const window = windowOf(now, HOUR_MS, HOURS);
	const [{ finished, sampled, coveredFrom }, counted] = await Promise.all([
		sampleFinished(queues, window, ["completed", "failed"]),
		countFinished(queues, window),
	]);

	const perBucket: Finished[][] = Array.from(
		{ length: window.count },
		() => [],
	);
	for (const entry of finished)
		perBucket[bucketIndex(window, entry.finishedOn)]?.push(entry);

	const buckets: HourlyBucket[] = bucketStarts(window).map((start, index) => {
		const entries = perBucket[index] ?? [];
		const durations = sortedValues(entries, (entry) => entry.durationMs);
		let completed = 0;
		let failed = 0;
		for (const queue of counted) {
			completed += queue.buckets[index]?.completed ?? 0;
			failed += queue.buckets[index]?.failed ?? 0;
		}
		return {
			start,
			completed,
			failed,
			avgDurationMs: average(durations),
			p95DurationMs: percentileOfSorted(durations, 95),
			avgWaitMs: average(sortedValues(entries, (entry) => entry.waitMs)),
		};
	});

	const completed = buckets.reduce((sum, bucket) => sum + bucket.completed, 0);
	const failed = buckets.reduce((sum, bucket) => sum + bucket.failed, 0);
	const total = completed + failed;
	const durations = sortedValues(finished, (entry) => entry.durationMs);
	const waits = sortedValues(finished, (entry) => entry.waitMs);
	const spanHours = Math.max(window.to - window.from, 1) / HOUR_MS;

	const queueRows = queues.map(({ queue }, index) => {
		const entries = finished.filter((entry) => entry.queue === queue.name);
		const counts = counted[index]?.buckets ?? [];
		return {
			queue: queue.name,
			completed: counts.reduce((sum, bucket) => sum + bucket.completed, 0),
			failed: counts.reduce((sum, bucket) => sum + bucket.failed, 0),
			p95DurationMs: percentileOfSorted(
				sortedValues(entries, (entry) => entry.durationMs),
				95,
			),
		};
	});

	const slowest = finished
		.filter(
			(entry): entry is Finished & { durationMs: number } =>
				entry.durationMs !== null,
		)
		.sort((a, b) => b.durationMs - a.durationMs)
		.slice(0, TOP_LIMIT)
		.map((entry) => ({
			...refOf(entry),
			name: entry.job.name,
			durationMs: entry.durationMs,
			finishedAt: new Date(entry.finishedOn).toISOString(),
		}));

	const byName = new Map<
		string,
		{
			queue: string;
			name: string;
			failed: number;
			total: number;
			latest: Finished | null;
		}
	>();
	for (const entry of finished) {
		// Where the cap cut one state short, failures and runs are compared over the span both samples cover.
		if (entry.finishedOn < (coveredFrom.get(entry.queue) ?? window.from))
			continue;
		// Senly puts record ids in job names (`webhook:deliver:evt_…`); masked, every delivery shares one row.
		const name = maskMessage(entry.job.name);
		const key = `${entry.queue}\n${name}`;
		const group = byName.get(key) ?? {
			queue: entry.queue,
			name,
			failed: 0,
			total: 0,
			latest: null,
		};
		group.total += 1;
		if (entry.failed) {
			group.failed += 1;
			if (!group.latest || entry.finishedOn > group.latest.finishedOn)
				group.latest = entry;
		}
		byName.set(key, group);
	}
	const failingNames = [...byName.values()]
		.flatMap((group) =>
			group.latest
				? [
						{
							queue: group.queue,
							name: group.name,
							failed: group.failed,
							total: group.total,
							errorRate: group.failed / group.total,
							latest: refOf(group.latest),
						},
					]
				: [],
		)
		.sort((a, b) => b.failed - a.failed || b.errorRate - a.errorRate)
		.slice(0, TOP_LIMIT);

	return {
		from: new Date(window.from).toISOString(),
		to: new Date(window.to).toISOString(),
		buckets,
		summary: {
			completed,
			failed,
			errorRate: total === 0 ? null : failed / total,
			throughputPerHour: total / spanHours,
			avgDurationMs: average(durations),
			p50DurationMs: percentileOfSorted(durations, 50),
			p95DurationMs: percentileOfSorted(durations, 95),
			avgWaitMs: average(waits),
			p95WaitMs: percentileOfSorted(waits, 95),
		},
		queues: queueRows,
		slowest,
		failingNames,
		sampled: sampled || counted.some((queue) => queue.capped),
	};
};

interface ErrorGroupDraft {
	group: JobErrorGroup;
	queues: Set<string>;
	names: Set<string>;
	firstSeen: number;
	lastSeen: number;
}

export const readErrors = async (
	queues: readonly JobsQueue[],
	now: Date,
): Promise<JobErrors> => {
	const window = windowOf(now, HOUR_MS, HOURS);
	const { finished, sampled } = await sampleFinished(queues, window, [
		"failed",
	]);

	const drafts = new Map<string, ErrorGroupDraft>();
	for (const entry of finished) {
		const reason = entry.job.failedReason?.replace(/\s+/g, " ").trim() ?? "";
		const errorClass = errorClassOf(
			entry.job.stacktrace,
			entry.job.failedReason,
		);
		const message = maskMessage(reason);
		const key = fingerprint(errorClass, message);
		const seen = entry.finishedOn;
		let draft = drafts.get(key);
		if (!draft) {
			draft = {
				group: {
					fingerprint: key,
					errorClass,
					message,
					sampleMessage: reason.slice(0, MESSAGE_MAX),
					count: 0,
					queues: [],
					names: [],
					firstSeen: "",
					lastSeen: "",
					hourly: Array.from({ length: window.count }, () => 0),
					latest: refOf(entry),
				},
				queues: new Set(),
				names: new Set(),
				firstSeen: seen,
				lastSeen: seen,
			};
			drafts.set(key, draft);
		}
		draft.group.count += 1;
		draft.queues.add(entry.queue);
		draft.names.add(maskMessage(entry.job.name));
		const index = bucketIndex(window, seen);
		if (index >= 0)
			draft.group.hourly[index] = (draft.group.hourly[index] ?? 0) + 1;
		draft.firstSeen = Math.min(draft.firstSeen, seen);
		if (seen >= draft.lastSeen) {
			draft.lastSeen = seen;
			draft.group.latest = refOf(entry);
			draft.group.sampleMessage = reason.slice(0, MESSAGE_MAX);
		}
	}

	const groups = [...drafts.values()]
		.sort((a, b) => b.group.count - a.group.count || b.lastSeen - a.lastSeen)
		.map(({ group, queues: queueNames, names, firstSeen, lastSeen }) => ({
			...group,
			queues: [...queueNames].sort(),
			names: [...names].sort(),
			firstSeen: new Date(firstSeen).toISOString(),
			lastSeen: new Date(lastSeen).toISOString(),
		}));

	return {
		from: new Date(window.from).toISOString(),
		to: new Date(window.to).toISOString(),
		groups,
		sampled,
	};
};
