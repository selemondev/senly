type State =
	| "active"
	| "waiting"
	| "waiting-children"
	| "prioritized"
	| "delayed"
	| "paused"
	| "completed"
	| "failed";

const STATES: readonly State[] = [
	"active",
	"waiting",
	"waiting-children",
	"prioritized",
	"delayed",
	"paused",
	"completed",
	"failed",
];

const LIST_STATES = new Map<string, State>([
	["wait", "waiting"],
	["paused", "paused"],
	["active", "active"],
]);

const ZSET_STATES = new Map<string, State>([
	["completed", "completed"],
	["failed", "failed"],
	["delayed", "delayed"],
	["prioritized", "prioritized"],
	["waiting-children", "waiting-children"],
]);

const stateOf = (type: string): State | undefined => {
	if (type === "wait") return "waiting";
	return STATES.find((state) => state === type);
};

const HOUR = 60 * 60 * 1000;

const seeded = (seed: string): (() => number) => {
	let hash = 2166136261;
	for (const char of seed) {
		hash ^= char.charCodeAt(0);
		hash = Math.imul(hash, 16777619);
	}
	let state = hash >>> 0;
	return () => {
		state = (state + 0x6d2b79f5) >>> 0;
		let next = state;
		next = Math.imul(next ^ (next >>> 15), next | 1);
		next ^= next + Math.imul(next ^ (next >>> 7), next | 61);
		return ((next ^ (next >>> 14)) >>> 0) / 4294967296;
	};
};

type Profile = {
	names: readonly string[];
	idPrefix: string;
	completed: number;
	failed: number;
	reasons: readonly string[];
};

const PROFILES = {
	"webhook-delivery": {
		names: ["deliver-webhook"],
		idPrefix: "whd",
		completed: 140,
		failed: 12,
		reasons: [
			"Endpoint responded with 500 Internal Server Error",
			"Request to https://hooks.example.com/senly timed out after 10000ms",
			"Endpoint responded with 410 Gone",
		],
	},
	"payment-process": {
		names: ["process-payment", "reconcile-payment", "send-refund"],
		idPrefix: "pi",
		completed: 96,
		failed: 7,
		reasons: [
			"Provider rejected the request: insufficient funds",
			"Provider did not confirm the payment within 120s",
		],
	},
	"invoice-process": {
		names: ["finalize-invoice", "collect-invoice"],
		idPrefix: "in",
		completed: 64,
		failed: 3,
		reasons: ["Customer has no default payment method"],
	},
	"subscription-process": {
		names: ["renew-subscription", "retry-dunning"],
		idPrefix: "sub",
		completed: 52,
		failed: 5,
		reasons: [
			"Renewal charge failed: card declined",
			"Subscription is past due after 3 attempts",
		],
	},
	"callback-intake": {
		names: ["ingest-callback"],
		idPrefix: "cb",
		completed: 118,
		failed: 4,
		reasons: ["Callback signature did not match"],
	},
	"email-delivery": {
		names: ["send-email"],
		idPrefix: "em",
		completed: 44,
		failed: 2,
		reasons: ["SMTP server refused the recipient"],
	},
	"test-clock-advance": {
		names: ["advance-clock"],
		idPrefix: "clock",
		completed: 8,
		failed: 0,
		reasons: [],
	},
} satisfies Record<string, Profile>;

const profileFor = (name: string): Profile => {
	const match = Object.entries(PROFILES).find(
		([key]) => name === key || name.endsWith(`-${key}`),
	);
	return (
		match?.[1] ?? {
			names: ["process"],
			idPrefix: "job",
			completed: 20,
			failed: 1,
			reasons: ["Job failed"],
		}
	);
};

type JsonPrimitive = string | number | boolean | null;
type JsonValue = JsonPrimitive | JsonValue[] | { [key: string]: JsonValue };
type JobProgress = number | string | boolean | { [key: string]: JsonValue };
type JobOptions = {
	jobId?: string;
	delay?: number;
	attempts?: number;
	[key: string]: JsonValue | undefined;
};
type JobHash = {
	timestamp: string;
	processedOn: string;
};
type ScoreBound = {
	value: number;
	open: boolean;
};

class DemoJob {
	progress: JobProgress = 0;
	attemptsMade = 0;
	attemptsStarted = 0;
	processedOn?: number;
	finishedOn?: number;
	delay?: number;
	failedReason?: string;
	stacktrace: string[] | null = null;
	returnvalue: JsonValue = null;
	logs: string[] = [];

	constructor(
		readonly queue: Queue,
		readonly id: string,
		readonly name: string,
		readonly data: JsonValue,
		readonly opts: JobOptions,
		readonly timestamp: number,
		public state: State,
	) {}

	async getState(): Promise<string> {
		return this.queue.jobs.has(this.id) ? this.state : "unknown";
	}

	async retry(): Promise<void> {
		this.state = this.queue.paused ? "paused" : "waiting";
		this.finishedOn = undefined;
		this.failedReason = undefined;
		this.stacktrace = null;
	}

	async promote(): Promise<void> {
		if (this.state === "delayed") this.state = "waiting";
		this.delay = 0;
	}

	async remove(): Promise<void> {
		this.queue.jobs.delete(this.id);
	}

	score(): number {
		if (this.state === "completed" || this.state === "failed") {
			return this.finishedOn ?? this.timestamp;
		}
		if (this.state === "delayed") return this.timestamp + (this.delay ?? 0);
		if (this.state === "active") return this.processedOn ?? this.timestamp;
		return this.timestamp;
	}

	hash(): JobHash {
		return {
			timestamp: String(this.timestamp),
			processedOn:
				this.processedOn === undefined ? "" : String(this.processedOn),
		};
	}
}

const registry = new Map<string, Queue>();

const parseKey = (key: string): { queue: Queue; rest: string } | undefined => {
	const match = /^bull:(.+):([^:]*)$/.exec(key);
	if (match === null) return undefined;
	const queue = registry.get(match[1] ?? "");
	return queue === undefined ? undefined : { queue, rest: match[2] ?? "" };
};

const bound = (raw: number | string): ScoreBound => {
	const text = String(raw);
	const open = text.startsWith("(");
	const body = open ? text.slice(1) : text;
	if (body === "+inf" || body === "inf") return { value: Infinity, open };
	if (body === "-inf") return { value: -Infinity, open };
	return { value: Number(body), open };
};

const within = (score: number, min: ScoreBound, max: ScoreBound): boolean =>
	(min.open ? score > min.value : score >= min.value) &&
	(max.open ? score < max.value : score <= max.value);

const zsetEntries = (key: string): DemoJob[] => {
	const parsed = parseKey(key);
	if (parsed === undefined) return [];
	const state = ZSET_STATES.get(parsed.rest);
	if (state === undefined) return [];
	return [...parsed.queue.jobs.values()].filter((job) => job.state === state);
};

const listEntries = (key: string): string[] => {
	const parsed = parseKey(key);
	if (parsed === undefined) return [];
	const state = LIST_STATES.get(parsed.rest);
	if (state === undefined) return [];
	return [...parsed.queue.jobs.values()]
		.filter((job) => job.state === state)
		.sort((a, b) => b.score() - a.score())
		.map((job) => job.id);
};

const zcount = (
	key: string,
	min: number | string,
	max: number | string,
): number => {
	const low = bound(min);
	const high = bound(max);
	return zsetEntries(key).filter((job) => within(job.score(), low, high))
		.length;
};

const demoRedis = {
	async zrevrangebyscore(
		key: string,
		max: number | string,
		min: number | string,
		...args: (string | number)[]
	): Promise<string[]> {
		const high = bound(max);
		const low = bound(min);
		const withScores = args.includes("WITHSCORES");
		const limitAt = args.indexOf("LIMIT");
		const offset = limitAt === -1 ? 0 : Number(args[limitAt + 1]);
		const count = limitAt === -1 ? Infinity : Number(args[limitAt + 2]);
		const sorted = zsetEntries(key)
			.filter((job) => within(job.score(), low, high))
			.sort((a, b) => b.score() - a.score() || Number(b.id) - Number(a.id));
		const page = sorted.slice(
			offset,
			count === Infinity || count < 0 ? undefined : offset + count,
		);
		return page.flatMap((job) =>
			withScores ? [job.id, String(job.score())] : [job.id],
		);
	},
	async lrange(key: string, start: number, stop: number): Promise<string[]> {
		const ids = listEntries(key);
		return ids.slice(start, stop < 0 ? ids.length + stop + 1 : stop + 1);
	},
	async lpos(key: string, element: string): Promise<number | null> {
		const index = listEntries(key).indexOf(element);
		return index === -1 ? null : index;
	},
	async hmget(key: string, ...fields: string[]): Promise<(string | null)[]> {
		const parsed = parseKey(key);
		const job = parsed?.queue.jobs.get(parsed.rest);
		if (job === undefined) return fields.map(() => null);
		const hash = job.hash();
		return fields.map((field) => {
			const value =
				field === "timestamp"
					? hash.timestamp
					: field === "processedOn"
						? hash.processedOn
						: undefined;
			return value === undefined || value === "" ? null : value;
		});
	},
	pipeline() {
		const replies: [null, number][] = [];
		const pipe = {
			zcount(key: string, min: number | string, max: number | string) {
				replies.push([null, zcount(key, min, max)]);
				return pipe;
			},
			async exec(): Promise<[null, number][]> {
				return replies;
			},
		};
		return pipe;
	},
};

type QueueBackend = { readonly client: Promise<typeof demoRedis> };

type Scheduler = {
	key: string;
	name: string;
	id?: string | null;
	every?: number | null;
	pattern?: string | null;
	tz?: string | null;
	next?: number | null;
	template?: { data?: unknown; opts?: object };
};

export class Queue {
	readonly jobs = new Map<string, DemoJob>();
	paused = false;
	private nextId = 1;
	private readonly schedulers: Scheduler[] = [];

	constructor(readonly name: string) {
		registry.set(name, this);
		this.seed();
	}

	private seed(): void {
		const random = seeded(this.name);
		const profile = profileFor(this.name);
		const now = Date.now();
		const pick = (items: readonly string[]): string => {
			const value = items[Math.floor(random() * items.length)];
			if (value === undefined) {
				throw new Error("bullmq demo stub: cannot pick from empty list");
			}
			return value;
		};
		const reference = () =>
			`${profile.idPrefix}_${Math.floor(random() * 0xffffffff)
				.toString(16)
				.padStart(8, "0")}`;

		const finished: Array<{ failed: boolean; at: number }> = [];
		for (let index = 0; index < profile.completed; index += 1) {
			finished.push({ failed: false, at: now - random() ** 1.6 * 24 * HOUR });
		}
		for (let index = 0; index < profile.failed; index += 1) {
			finished.push({ failed: true, at: now - random() * 24 * HOUR });
		}
		const olderCompleted = Math.round(profile.completed * 1.4);
		for (let index = 0; index < olderCompleted; index += 1) {
			finished.push({
				failed: false,
				at: now - (24 + random() * 6 * 24) * HOUR,
			});
		}
		const olderFailed = Math.round(profile.failed * 1.2);
		for (let index = 0; index < olderFailed; index += 1) {
			finished.push({
				failed: true,
				at: now - (24 + random() * 6 * 24) * HOUR,
			});
		}
		finished.sort((a, b) => a.at - b.at);

		for (const entry of finished) {
			const duration = 40 + Math.floor(random() * 2400);
			const wait = 5 + Math.floor(random() * 900);
			const processedOn = Math.round(entry.at - duration);
			const job = this.create(
				pick(profile.names),
				{ id: reference() },
				{ attempts: 3 },
				processedOn - wait,
				entry.failed ? "failed" : "completed",
			);
			job.processedOn = processedOn;
			job.finishedOn = Math.round(entry.at);
			job.progress = 100;
			if (entry.failed) {
				const reason = pick(profile.reasons);
				job.attemptsMade = 3;
				job.attemptsStarted = 3;
				job.failedReason = reason;
				job.stacktrace = [
					`Error: ${reason}\n    at process (src/queue/workers/${this.name}.ts:${String(40 + Math.floor(random() * 200))}:11)\n    at Worker.processJob (node_modules/bullmq/dist/esm/classes/worker.js:512:28)`,
				];
				job.logs = ["Started", `Attempt 3 failed: ${reason}`];
			} else {
				job.attemptsMade = random() < 0.08 ? 2 : 1;
				job.attemptsStarted = job.attemptsMade;
				job.returnvalue = { ok: true };
				job.logs = ["Started", `Finished in ${String(duration)}ms`];
			}
		}

		const active = Math.floor(random() * 3);
		for (let index = 0; index < active; index += 1) {
			const job = this.create(
				pick(profile.names),
				{ id: reference() },
				{ attempts: 3 },
				now - 4000 - Math.floor(random() * 20000),
				"active",
			);
			job.processedOn = now - Math.floor(random() * 3000);
			job.attemptsStarted = 1;
			job.progress = Math.floor(random() * 90);
			job.logs = ["Started"];
		}

		const waiting = Math.floor(random() * 6);
		for (let index = 0; index < waiting; index += 1) {
			this.create(
				pick(profile.names),
				{ id: reference() },
				{ attempts: 3 },
				now - Math.floor(random() * 60000),
				"waiting",
			);
		}

		const delayed = Math.floor(random() * 4);
		for (let index = 0; index < delayed; index += 1) {
			const job = this.create(
				pick(profile.names),
				{ id: reference() },
				{ attempts: 3 },
				now - Math.floor(random() * HOUR),
				"delayed",
			);
			job.delay = Math.floor(HOUR + random() * 6 * HOUR);
		}

		if (profile.names.includes("renew-subscription")) {
			this.schedulers.push({
				key: "renewal-sweep",
				name: "renew-subscription",
				id: "renewal-sweep",
				every: 15 * 60 * 1000,
				next: now + Math.floor(random() * 15 * 60 * 1000),
				template: { data: {}, opts: {} },
			});
		}
		if (profile.names.includes("collect-invoice")) {
			this.schedulers.push({
				key: "invoice-collection",
				name: "collect-invoice",
				id: "invoice-collection",
				pattern: "0 * * * *",
				tz: "UTC",
				next: Math.ceil(now / HOUR) * HOUR,
				template: { data: {}, opts: {} },
			});
		}
	}

	private create(
		name: string,
		data: JsonValue,
		opts: JobOptions,
		timestamp: number,
		state: State,
	): DemoJob {
		const requested = opts.jobId;
		const id =
			requested !== undefined && requested !== ""
				? requested
				: String(this.nextId++);
		const job = new DemoJob(this, id, name, data, opts, timestamp, state);
		this.jobs.set(id, job);
		return job;
	}

	toKey(type: string): string {
		return `bull:${this.name}:${type}`;
	}

	getBackend(): QueueBackend {
		return { client: Promise.resolve(demoRedis) };
	}

	async add(
		name: string,
		data: JsonValue,
		opts: JobOptions = {},
	): Promise<DemoJob> {
		const delay =
			opts.delay !== undefined && Number.isFinite(opts.delay) ? opts.delay : 0;
		const job = this.create(
			name,
			data,
			opts,
			Date.now(),
			delay > 0 ? "delayed" : this.paused ? "paused" : "waiting",
		);
		if (delay > 0) job.delay = delay;
		return job;
	}

	async addBulk(
		jobs: Array<{
			name: string;
			data: JsonValue;
			opts?: JobOptions;
		}>,
	): Promise<DemoJob[]> {
		return Promise.all(
			jobs.map((job) => this.add(job.name, job.data, job.opts)),
		);
	}

	async upsertJobScheduler(): Promise<void> {}

	async removeJobScheduler(): Promise<void> {}

	async getJobSchedulers(): Promise<Scheduler[]> {
		return this.schedulers;
	}

	async getJob(id: string): Promise<DemoJob | undefined> {
		return this.jobs.get(id);
	}

	async getJobState(id: string): Promise<string> {
		return this.jobs.get(id)?.state ?? "unknown";
	}

	async getJobLogs(
		id: string,
		start = 0,
		end = -1,
		asc = true,
	): Promise<{ logs: string[]; count: number }> {
		const all = this.jobs.get(id)?.logs ?? [];
		const ordered = asc ? all : [...all].reverse();
		return {
			logs: ordered.slice(start, end < 0 ? ordered.length + end + 1 : end + 1),
			count: all.length,
		};
	}

	async remove(id: string): Promise<number> {
		return this.jobs.delete(id) ? 1 : 0;
	}

	async getJobs(
		types: string[] | string = [],
		start = 0,
		end = -1,
		asc = false,
	): Promise<DemoJob[]> {
		const wanted = new Set(
			(Array.isArray(types) ? types : [types]).flatMap((type) => {
				const state = stateOf(type);
				return state === undefined ? [] : [state];
			}),
		);
		const matched = [...this.jobs.values()]
			.filter((job) => wanted.size === 0 || wanted.has(job.state))
			.sort((a, b) => (asc ? a.score() - b.score() : b.score() - a.score()));
		return matched.slice(start, end < 0 ? matched.length + end + 1 : end + 1);
	}

	async getJobCounts(...types: string[]): Promise<Record<string, number>> {
		const counts: Record<string, number> = {};
		const asked = types.length === 0 ? [...STATES] : types;
		for (const type of asked) {
			const state = stateOf(type);
			counts[type] =
				state === undefined
					? 0
					: [...this.jobs.values()].filter((job) => job.state === state).length;
		}
		return counts;
	}

	async isPaused(): Promise<boolean> {
		return this.paused;
	}

	async getWorkersCount(): Promise<number> {
		return this.paused ? 0 : 1;
	}

	async pause(): Promise<void> {
		this.paused = true;
		for (const job of this.jobs.values()) {
			if (job.state === "waiting") job.state = "paused";
		}
	}

	async resume(): Promise<void> {
		this.paused = false;
		for (const job of this.jobs.values()) {
			if (job.state === "paused") job.state = "waiting";
		}
	}

	async clean(
		grace: number,
		limit: number,
		type = "completed",
	): Promise<string[]> {
		const state = stateOf(type);
		const cutoff = Date.now() - grace;
		const removed: string[] = [];
		for (const job of this.jobs.values()) {
			if (limit > 0 && removed.length >= limit) break;
			if (job.state !== state) continue;
			if ((job.finishedOn ?? job.timestamp) > cutoff) continue;
			this.jobs.delete(job.id);
			removed.push(job.id);
		}
		return removed;
	}

	async close(): Promise<void> {}

	async waitUntilReady(): Promise<void> {}

	on(): this {
		return this;
	}
}

export class QueueEvents {
	on(): this {
		return this;
	}

	async close(): Promise<void> {}
}

export class Worker {
	constructor() {
		throw new Error("bullmq workers do not run in the browser demo");
	}
}

export class UnrecoverableError extends Error {}

export class DelayedError extends Error {}

type RedisClientMethods = {
	connect?: unknown;
	disconnect?: unknown;
	duplicate?: unknown;
};

export const isRedisInstance = (
	connection: RedisClientMethods | null | undefined,
): boolean =>
	connection?.connect instanceof Function &&
	connection.disconnect instanceof Function &&
	connection.duplicate instanceof Function;

export default {
	Queue,
	QueueEvents,
	Worker,
	UnrecoverableError,
	DelayedError,
	isRedisInstance,
};
