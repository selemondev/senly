// Fills the fixture Redis with BullMQ history shaped like a running Senly app: the real queue names,
// job names, jobIds, payloads, return values and worker errors, over ids the Postgres seed created.
// BullMQ stamps every job with the wall clock, so the script runs each job through a throwaway
// worker and then rewrites the timestamps in the job hashes and finished-state zsets.
import { createHash } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";

import {
	type ConnectionOptions,
	type Job,
	type JobsOptions,
	Queue,
	UnrecoverableError,
	Worker,
} from "bullmq";
import { Redis } from "ioredis";

import { REDIS_URL } from "./containers";
import { pool } from "./database";

const RANDOM_SEED = 0x5e1_0b5;
const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
/** Inside the 7-day failed-job retention, so BullMQ never trims the oldest seeded failures. */
const HISTORY_WINDOW_MS = 6.9 * DAY_MS;
/** Share of finished jobs placed in the last 24 hours; the rest spread over the older six days. */
const RECENT_SHARE = 0.55;
const SETTLE_TIMEOUT_MS = 120_000;
const BASE_URL = process.env.SENLY_BASE_URL ?? "http://127.0.0.1:3000";
const PROVIDER = "DARAJA";
const PROVIDER_ACCOUNT_ID = "default";

/** Floored to the minute so two runs in the same minute write identical jobIds and timestamps. */
const anchor = Math.floor(Date.now() / MINUTE_MS) * MINUTE_MS;

type QueueKey = "webhook" | "payment" | "invoice" | "subscription" | "email";
type Backoff = {
	type: "custom" | "exponential";
	delay: number;
	jitter: number;
};

/** Mirrors `DEFAULT_QUEUE_JOB_OPTIONS` in packages/senly/src/queue/constant.ts. */
const QUEUES: Record<
	QueueKey,
	{ name: string; attempts: number; backoff: Backoff }
> = {
	webhook: {
		name: "senly-webhook-delivery",
		attempts: 9,
		backoff: { type: "custom", delay: 0, jitter: 0 },
	},
	payment: {
		name: "senly-payment-process",
		attempts: 3,
		backoff: { type: "exponential", delay: 10_000, jitter: 0.5 },
	},
	invoice: {
		name: "senly-invoice-process",
		attempts: 3,
		backoff: { type: "exponential", delay: 60_000, jitter: 0.5 },
	},
	subscription: {
		name: "senly-subscription-process",
		attempts: 3,
		backoff: { type: "exponential", delay: 60_000, jitter: 0.5 },
	},
	email: {
		name: "senly-email-delivery",
		attempts: 4,
		backoff: { type: "exponential", delay: 30_000, jitter: 0.5 },
	},
};
const QUEUE_KEYS: QueueKey[] = [
	"webhook",
	"payment",
	"invoice",
	"subscription",
	"email",
];

/** BullMQ stores job data and return values as JSON; `undefined` fields drop out. */
type Json =
	| string
	| number
	| boolean
	| null
	| undefined
	| Json[]
	| { [key: string]: Json };
type JsonObject = { [key: string]: Json };

/** Senly keeps completed jobs for a day; the fixture keeps 8 so the first completion does not trim the seeded week of history. */
const RETENTION_AGE_S = 8 * 24 * 60 * 60;
const RETENTION = {
	removeOnComplete: { age: RETENTION_AGE_S, count: 10_000 },
	removeOnFail: { age: RETENTION_AGE_S, count: 50_000 },
};

/** `WEBHOOK_RETRY_SCHEDULE_SECONDS`: the delay before retry N is entry N. */
const WEBHOOK_RETRY_SCHEDULE_MS = [
	0, 5, 30, 120, 300, 600, 1080, 1080, 1080,
].map((minutes) => minutes * MINUTE_MS);

interface SchedulerDef {
	key: string;
	queue: QueueKey;
	every: number;
	name: string;
	type: string;
}

/** `registerScheduledJobs` in packages/senly/src/queue/scheduler.ts, minus the env-gated pull-recovery sweep. */
const SCHEDULERS: SchedulerDef[] = [
	{
		key: "webhook-reconcile-pending",
		queue: "webhook",
		every: 60_000,
		name: "reconcile-pending-webhooks",
		type: "reconcile_pending",
	},
	{
		key: "subscription-renewal-check",
		queue: "subscription",
		every: 60_000,
		name: "check-renewals",
		type: "renewal_check",
	},
	{
		key: "subscription-trial-end-check",
		queue: "subscription",
		every: 60_000,
		name: "check-trial-ends",
		type: "trial_end_check",
	},
	{
		key: "subscription-resume-check",
		queue: "subscription",
		every: 60_000,
		name: "check-resumes",
		type: "resume_check",
	},
	{
		key: "invoice-auto-finalize-check",
		queue: "invoice",
		every: 5 * MINUTE_MS,
		name: "check-auto-finalize",
		type: "auto_finalize_check",
	},
	{
		key: "invoice-dunning-sweep",
		queue: "invoice",
		every: 15 * MINUTE_MS,
		name: "sweep-arrears-invoices",
		type: "invoice_dunning_sweep",
	},
	{
		key: "payment-status-poll",
		queue: "payment",
		every: 30_000,
		name: "poll-stuck-payments",
		type: "status_poll",
	},
	{
		key: "refund-status-sweep",
		queue: "payment",
		every: 5 * MINUTE_MS,
		name: "sweep-stale-refunds",
		type: "refund_status_sweep",
	},
	{
		key: "ledger-conservation-check",
		queue: "payment",
		every: 5 * MINUTE_MS,
		name: "check-ledger-conservation",
		type: "ledger_conservation_check",
	},
	{
		key: "checkout-session-expiry-sweep",
		queue: "payment",
		every: 5 * MINUTE_MS,
		name: "expire-checkout-sessions",
		type: "checkout_session_expiry_sweep",
	},
	{
		key: "dunning-retry-check",
		queue: "subscription",
		every: 15 * MINUTE_MS,
		name: "check-dunning-retries",
		type: "dunning_check",
	},
	{
		key: "benefit-fulfillment-sweep",
		queue: "subscription",
		every: 15 * MINUTE_MS,
		name: "sweep-pending-benefit-fulfillments",
		type: "benefit_fulfillment_sweep",
	},
];

// mulberry32, the generator seed.ts uses.
const createRandom = (seed: number) => {
	let state = seed >>> 0;
	return () => {
		state = (state + 0x6d2b79f5) >>> 0;
		let t = state;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
	};
};
const random = createRandom(RANDOM_SEED);
const int = (min: number, max: number) =>
	min + Math.floor(random() * (max - min + 1));
const chance = (probability: number) => random() < probability;
const pick = <T>(items: readonly T[]): T => {
	const item = items[Math.floor(random() * items.length)];
	if (item === undefined) throw new Error("pick() needs a non-empty list");
	return item;
};
const fakeUuid = () => {
	const hex = Array.from({ length: 32 }, () => int(0, 15).toString(16)).join(
		"",
	);
	return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-7${hex.slice(13, 16)}-${(8 + int(0, 3)).toString(16)}${hex.slice(17, 20)}-${hex.slice(20)}`;
};

/** Senly's public id prefixes (`PREFIXES` in packages/senly/src/db/utils): adapters hand workers prefixed ids. */
const ids = {
	customer: (id: string) => `cus_${id}`,
	paymentIntent: (id: string) => `pi_${id}`,
	invoice: (id: string) => `in_${id}`,
	subscription: (id: string) => `sub_${id}`,
	refund: (id: string) => `ref_${id}`,
	event: (id: string) => `evt_${id}`,
	endpoint: (id: string) => `we_${id}`,
	delivery: (id: string) => `whd_${id}`,
};

// Plain JSON.stringify: these hashes only need to be stable ids, not byte-equal to Senly's stable-stringify hashes.
const sha256 = (value: JsonObject) =>
	createHash("sha256").update(JSON.stringify(value)).digest("hex");

interface Failure {
	error: "Error" | "TypeError" | "TimeoutError" | "API_ERROR" | "Unrecoverable";
	message: string;
}

const toError = (failure: Failure): Error => {
	if (failure.error === "Unrecoverable") {
		return new UnrecoverableError(failure.message);
	}
	if (failure.error === "TypeError") return new TypeError(failure.message);
	const error = new Error(failure.message);
	if (failure.error !== "Error") error.name = failure.error;
	return error;
};

type Final = "completed" | "failed" | "retrying";

interface HistoryJob {
	queue: QueueKey;
	name: string;
	jobId: string;
	data: JsonObject;
	priority?: number;
	/** Thrown on attempts 1..n in order; the attempt after the last one returns `returnvalue`. */
	failures: Failure[];
	final: Final;
	returnvalue?: Json;
	/** For `retrying`: the backoff after the last failure, so the job waits in `delayed`. */
	retryInMs?: number;
	scheduler?: SchedulerDef;
	timestamp: number;
	processedOn: number;
	finishedOn: number | null;
}

const history: HistoryJob[] = [];

/** Age of a finished job: dense in the last 24h, sparser across the six days before, never older than the window allows. */
const sampleAge = (spanMs: number) => {
	const maxAge = HISTORY_WINDOW_MS - spanMs;
	if (maxAge <= DAY_MS || chance(RECENT_SHARE)) {
		return int(MINUTE_MS, Math.min(DAY_MS, maxAge));
	}
	return int(DAY_MS, maxAge);
};

const waitMs = () => (chance(0.08) ? int(1_500, 20_000) : int(2, 140));

/** BullMQ's exponential backoff with jitter, or Senly's webhook schedule with ±25%. */
const retryGapMs = (queue: QueueKey, attempt: number) => {
	if (queue === "webhook") {
		const base = WEBHOOK_RETRY_SCHEDULE_MS[Math.min(attempt, 8)] ?? 0;
		return Math.round(base * (0.75 + random() * 0.5));
	}
	const { delay = 0, jitter = 0 } = QUEUES[queue].backoff;
	const full = delay * 2 ** (attempt - 1);
	return Math.round(full * (1 - jitter) + random() * full * jitter);
};

interface JobSpec {
	queue: QueueKey;
	name: string;
	jobId: string;
	data: JsonObject;
	priority?: number;
	failures?: Failure[];
	final?: Final;
	returnvalue?: Json;
	durationMs: [number, number];
}

/** Places a job's attempts on the timeline; `extraWaitMs` covers a delay the job was enqueued with. */
const addHistory = (spec: JobSpec, extraWaitMs = 0) => {
	const failures = spec.failures ?? [];
	const final = spec.final ?? "completed";
	const gaps = failures
		.slice(0, final === "failed" ? failures.length - 1 : failures.length)
		.map((_, index) => retryGapMs(spec.queue, index + 1));
	const durations = [...failures, null].map(() =>
		int(spec.durationMs[0], spec.durationMs[1]),
	);
	const wait = waitMs() + extraWaitMs;
	const span =
		gaps.reduce((sum, gap) => sum + gap, 0) +
		durations.reduce((sum, duration) => sum + duration, 0) +
		wait;
	const finishedOn = anchor - sampleAge(span);
	const lastDuration = durations.at(-1) ?? 0;
	const processedOn = finishedOn - lastDuration;
	history.push({
		queue: spec.queue,
		name: spec.name,
		jobId: spec.jobId,
		data: spec.data,
		priority: spec.priority,
		failures,
		final,
		returnvalue: spec.returnvalue,
		timestamp: finishedOn - span,
		processedOn,
		finishedOn,
	});
};

/** A webhook job mid-retry: failed `failures.length` times, last tried minutes ago, next try scheduled. */
const addRetrying = (spec: JobSpec & { failures: Failure[] }) => {
	const gaps = spec.failures
		.slice(0, -1)
		.map((_, index) => retryGapMs(spec.queue, index + 1));
	const processedOn = anchor - int(2 * MINUTE_MS, 40 * MINUTE_MS);
	history.push({
		...spec,
		final: "retrying",
		retryInMs: retryGapMs(spec.queue, spec.failures.length),
		timestamp: processedOn - gaps.reduce((sum, gap) => sum + gap, 0) - waitMs(),
		processedOn,
		finishedOn: null,
	});
};

/** Scheduler runs land on the scheduler's cadence; the newest one is a full period ago. */
const addSweepRuns = (
	key: string,
	runs: number,
	durationMs: [number, number],
	returnvalue: () => Json,
	failed?: Failure,
) => {
	const scheduler = SCHEDULERS.find((entry) => entry.key === key);
	if (!scheduler) throw new Error(`Unknown scheduler ${key}`);
	const latest =
		Math.floor(anchor / scheduler.every) * scheduler.every - scheduler.every;
	const slots = new Set<number>([latest]);
	while (slots.size < runs) {
		const slot =
			Math.floor((anchor - sampleAge(scheduler.every)) / scheduler.every) *
			scheduler.every;
		slots.add(Math.min(slot, latest));
	}
	const failedSlot = failed ? [...slots][int(1, runs - 1)] : undefined;
	for (const slot of slots) {
		const failures =
			slot === failedSlot && failed
				? Array.from({ length: QUEUES[scheduler.queue].attempts }, () => failed)
				: [];
		const gaps = failures
			.slice(1)
			.map((_, index) => retryGapMs(scheduler.queue, index + 1));
		const processedOn =
			slot + int(1, 60) + gaps.reduce((sum, gap) => sum + gap, 0);
		history.push({
			queue: scheduler.queue,
			name: scheduler.name,
			jobId: `repeat:${key}:${slot}`,
			data: { type: scheduler.type },
			failures,
			final: failures.length > 0 ? "failed" : "completed",
			returnvalue: failures.length > 0 ? undefined : returnvalue(),
			scheduler,
			timestamp: slot,
			processedOn,
			finishedOn: processedOn + int(durationMs[0], durationMs[1]),
		});
	}
};

interface LiveJob {
	queue: QueueKey;
	name: string;
	jobId: string;
	data: JsonObject;
	priority?: number;
	delayMs?: number;
	/** How long a waiting job has already waited; delayed jobs keep BullMQ's timestamps. */
	ageMs?: number;
}

const live: LiveJob[] = [];

interface DeliveryRow {
	id: string;
	endpoint_id: string;
	event_id: string;
	url: string;
	payload: JsonObject;
	status: string;
	trigger: string;
	status_code: number | null;
	type: string;
	api_version: string | null;
}
interface PaymentIntentRow {
	id: string;
	customer_id: string;
	amount: number;
	currency: string;
	phone_number: string | null;
	status: string;
	provider_transaction_id: string | null;
	provider_metadata: { merchant_request_id?: string } | null;
	description: string | null;
	invoice_number: string | null;
}
interface RefundRow {
	id: string;
	provider_reference: string | null;
}
interface InvoiceRow {
	id: string;
	number: string;
	status: string;
	collection_method: string;
	customer_id: string;
	subscription_id: string | null;
	payment_intent_id: string | null;
	amount_due: number;
	amount_paid: number;
	due_date: Date | null;
	payment_token: string | null;
	customer_email: string | null;
}
interface SubscriptionRow {
	id: string;
	customer_id: string;
	status: string;
	trial_end: Date | null;
	email: string;
}

const readRows = async () => {
	const [deliveries, paymentIntents, refunds, invoices, subscriptions] =
		await Promise.all([
			pool.query<DeliveryRow>(
				`select d.id, d.endpoint_id, d.event_id, d.url, d.payload, d.status, d.trigger,
					d.status_code, e.type, e.api_version
				from webhook_deliveries d join events e on e.id = d.event_id
				order by d.created_at desc, d.id`,
			),
			pool.query<PaymentIntentRow>(
				`select p.id, p.customer_id, p.amount, p.currency, p.phone_number, p.status,
					p.provider_transaction_id, p.provider_metadata, p.description,
					i.number as invoice_number
				from payment_intents p left join invoices i on i.id = p.invoice_id
				order by p.created_at desc, p.id`,
			),
			pool.query<RefundRow>(
				`select id, provider_reference from refunds order by created_at desc, id`,
			),
			pool.query<InvoiceRow>(
				`select id, number, status, collection_method, customer_id, subscription_id,
					payment_intent_id, amount_due, amount_paid, due_date, payment_token, customer_email
				from invoices order by created_at desc, id`,
			),
			pool.query<SubscriptionRow>(
				`select s.id, s.customer_id, s.status, s.trial_end, c.email
				from subscriptions s join customers c on c.id = s.customer_id
				order by s.created_at desc, s.id`,
			),
		]);
	return {
		deliveries: deliveries.rows,
		paymentIntents: paymentIntents.rows,
		refunds: refunds.rows,
		invoices: invoices.rows,
		subscriptions: subscriptions.rows,
	};
};

const unixSeconds = (ms: number) => Math.floor(ms / 1000);

const HTTP_503: Failure = {
	error: "Error",
	message: 'HTTP 503: {"error":"upstream returned 503"}',
};
const HTTP_502: Failure = {
	error: "Error",
	message:
		"HTTP 502: <html><head><title>502 Bad Gateway</title></head><body><center><h1>502 Bad Gateway</h1></center><hr><center>nginx</center></body></html>",
};
const WEBHOOK_FAILURES: Failure[] = [
	HTTP_503,
	HTTP_502,
	{ error: "Error", message: 'HTTP 500: {"message":"Internal Server Error"}' },
	{
		error: "Error",
		message: 'HTTP 429: {"error":"rate_limited","retry_after":30}',
	},
	{
		error: "TimeoutError",
		message: "The operation was aborted due to timeout",
	},
	{ error: "TypeError", message: "fetch failed" },
];
const PROVIDER_UNAVAILABLE: Failure = {
	error: "API_ERROR",
	message: "Provider unavailable.",
};
const PG_TIMEOUT: Failure = {
	error: "Error",
	message: "Connection terminated due to connection timeout",
};

const planWebhooks = (rows: DeliveryRow[]) => {
	const succeeded = rows
		.filter((row) => row.status === "SUCCEEDED")
		.slice(0, 110);
	const others = rows.filter((row) => row.status !== "SUCCEEDED");
	for (const row of [...others, ...succeeded]) {
		const data = {
			type: "delivery",
			data: {
				delivery_id: ids.delivery(row.id),
				endpoint_id: ids.endpoint(row.endpoint_id),
				event_id: ids.event(row.event_id),
				event_type: row.type,
				url: row.url,
				payload: row.payload,
				api_version: row.api_version ?? "2026-08-27",
				trigger: row.trigger,
			},
		};
		const spec: JobSpec = {
			queue: "webhook",
			name: `webhook:deliver:${ids.event(row.event_id)}`,
			jobId: `wh-${ids.delivery(row.id)}`,
			data,
			durationMs: [60, 1_800],
		};
		if (row.status === "PENDING") {
			live.push({ ...spec, ageMs: int(1, 6) * MINUTE_MS });
		} else if (row.status === "RETRYING") {
			addRetrying({
				...spec,
				failures: [HTTP_503, HTTP_503, HTTP_503],
			});
		} else if (row.status === "FAILED") {
			const failure = row.status_code === 502 ? HTTP_502 : HTTP_503;
			addHistory({
				...spec,
				durationMs: [40, 600],
				failures: Array.from(
					{ length: QUEUES.webhook.attempts },
					() => failure,
				),
				final: "failed",
			});
		} else {
			addHistory({
				...spec,
				failures: chance(0.12)
					? Array.from({ length: int(1, 2) }, () => pick(WEBHOOK_FAILURES))
					: [],
			});
		}
	}
	addHistory({
		queue: "webhook",
		name: "webhook:reconcile",
		jobId: "webhook-reconcile",
		data: { type: "reconcile_pending" },
		durationMs: [15, 120],
	});
	addSweepRuns("webhook-reconcile-pending", 36, [8, 140], () => undefined);
};

const callbackFor = (row: PaymentIntentRow, success: boolean) => {
	const checkoutRequestId = row.provider_transaction_id ?? "";
	const merchantRequestId =
		row.provider_metadata?.merchant_request_id ??
		`${int(10_000, 99_999)}-${int(10_000_000, 99_999_999)}-1`;
	const receipt = `T${int(10, 99)}${Array.from({ length: 7 }, () => pick("ABCDEFGHJKLMNPQRSTUVWXYZ0123456789".split(""))).join("")}`;
	const phone = (row.phone_number ?? "+254700000000").replace("+", "");
	const transactionDate = "20260105091512";
	const stkCallback = {
		MerchantRequestID: merchantRequestId,
		CheckoutRequestID: checkoutRequestId,
		ResultCode: success ? 0 : 1032,
		ResultDesc: success
			? "The service request is processed successfully."
			: "Request Cancelled by user.",
		CallbackMetadata: success
			? {
					Item: [
						{ Name: "Amount", Value: row.amount / 100 },
						{ Name: "MpesaReceiptNumber", Value: receipt },
						{ Name: "TransactionDate", Value: Number(transactionDate) },
						{ Name: "PhoneNumber", Value: Number(phone) },
					],
				}
			: undefined,
	};
	const parsed = {
		merchant_request_id: merchantRequestId,
		checkout_request_id: checkoutRequestId,
		result_code: stkCallback.ResultCode,
		result_desc: stkCallback.ResultDesc,
		amount: success ? row.amount : undefined,
		provider_receipt_number: success ? receipt : undefined,
		transaction_date: success ? transactionDate : undefined,
		phone_number: success ? phone : undefined,
	};
	const rawCallback = { ...parsed, callback: { Body: { stkCallback } } };
	const providerEventId = sha256({
		provider: PROVIDER,
		checkout_request_id: parsed.checkout_request_id,
		result_code: parsed.result_code,
		provider_receipt_number: parsed.provider_receipt_number ?? null,
		amount: parsed.amount ?? null,
		phone_number: parsed.phone_number ?? null,
		transaction_date: parsed.transaction_date ?? null,
	});
	return {
		name: `payment:callback:${PROVIDER}`,
		jobId: `cb-${providerEventId}`,
		data: {
			type: "callback",
			data: {
				provider: PROVIDER,
				provider_account_id: PROVIDER_ACCOUNT_ID,
				payment_intent_id: ids.paymentIntent(row.id),
				provider_transaction_id: checkoutRequestId,
				provider_event_id: providerEventId,
				provider_event_payload_hash: sha256(rawCallback),
				merchant_request_id: parsed.merchant_request_id,
				provider_receipt_number: parsed.provider_receipt_number,
				amount: parsed.amount,
				phone_number: parsed.phone_number,
				transaction_date: parsed.transaction_date,
				result_code: parsed.result_code,
				result_description: parsed.result_desc,
				raw_callback: rawCallback,
			},
		},
	};
};

const initiationData = (
	row: PaymentIntentRow,
	id = ids.paymentIntent(row.id),
) => ({
	type: "payment_initiation",
	data: {
		payment_intent_id: id,
		provider: PROVIDER,
		provider_account_id: PROVIDER_ACCOUNT_ID,
		phone_number: row.phone_number ?? "+254700000000",
		amount: row.amount,
		currency: row.currency,
		description: row.description ?? undefined,
		account_reference: row.invoice_number ?? undefined,
	},
});

const statusCheckData = (row: PaymentIntentRow, attempt: number) => ({
	type: "status_check",
	data: {
		payment_intent_id: ids.paymentIntent(row.id),
		provider: PROVIDER,
		provider_account_id: PROVIDER_ACCOUNT_ID,
		provider_transaction_id: row.provider_transaction_id ?? "",
		attempt,
		max_attempts: 3,
	},
});

const planPayments = (rows: PaymentIntentRow[], refunds: RefundRow[]) => {
	const settled = rows.filter((row) =>
		["SUCCEEDED", "FAILED", "CANCELED"].includes(row.status),
	);
	for (const [index, row] of settled.slice(0, 60).entries()) {
		const finalFailure = row.status === "FAILED" && index % 6 === 0;
		addHistory({
			queue: "payment",
			name: `payment:initiate:${PROVIDER}`,
			jobId: `pay-init-${ids.paymentIntent(row.id)}`,
			data: initiationData(row),
			durationMs: [400, 2_500],
			failures: finalFailure
				? [PROVIDER_UNAVAILABLE, PROVIDER_UNAVAILABLE, PROVIDER_UNAVAILABLE]
				: chance(0.1)
					? [PROVIDER_UNAVAILABLE]
					: [],
			final: finalFailure ? "failed" : "completed",
		});
	}
	const template = settled[0];
	if (template) {
		for (let index = 0; index < 2; index += 1) {
			const missing = ids.paymentIntent(fakeUuid());
			addHistory({
				queue: "payment",
				name: `payment:initiate:${PROVIDER}`,
				jobId: `pay-init-${missing}`,
				data: initiationData(template, missing),
				durationMs: [4, 30],
				failures: Array.from({ length: 3 }, () => ({
					error: "Error" as const,
					message: `Payment intent ${missing} not found`,
				})),
				final: "failed",
			});
		}
	}
	const withReceipts = settled.filter(
		(row) => row.provider_transaction_id && row.status !== "CANCELED",
	);
	for (const row of withReceipts.slice(0, 45)) {
		addHistory({
			queue: "payment",
			...callbackFor(row, row.status === "SUCCEEDED"),
			priority: 1,
			durationMs: [30, 250],
		});
	}
	for (const row of withReceipts.slice(0, 18)) {
		const attempt = chance(0.7) ? 1 : int(2, 3);
		const delay = [30_000, 60_000, 120_000][attempt - 1] ?? 30_000;
		const job: JobSpec = {
			queue: "payment",
			name: `payment:status_check:${PROVIDER}`,
			jobId: "",
			data: statusCheckData(row, attempt),
			durationMs: [300, 1_500],
		};
		addHistory(job, delay);
		const placed = history.at(-1);
		if (placed)
			placed.jobId = `sc-${ids.paymentIntent(row.id)}-${placed.timestamp}`;
	}
	for (const [index, refund] of refunds.entries()) {
		const refundId = ids.refund(refund.id);
		addHistory({
			queue: "payment",
			name: `refund:initiate:${PROVIDER}`,
			jobId: `refund-init-${refundId}`,
			data: {
				type: "refund_initiation",
				data: {
					refund_id: refundId,
					provider: PROVIDER,
					provider_account_id: PROVIDER_ACCOUNT_ID,
				},
			},
			durationMs: [500, 2_200],
			failures: index === 0 ? [PROVIDER_UNAVAILABLE] : [],
		});
		const raw = {
			Result: {
				ResultType: 0,
				ResultCode: 0,
				ResultDesc: "The service request is processed successfully.",
				OriginatorConversationID: `${int(1000, 9999)}-${int(1_000_000, 9_999_999)}-1`,
				ConversationID: `AG_20260105_${int(10_000_000, 99_999_999)}`,
				TransactionID:
					refund.provider_reference ?? `UA${int(10_000_000, 99_999_999)}`,
			},
		};
		const eventId = sha256({
			provider: PROVIDER,
			refund_id: refundId,
			result: raw.Result,
		});
		addHistory({
			queue: "payment",
			name: `refund:result:${PROVIDER}`,
			jobId: `refund-result-${eventId}`,
			priority: 1,
			data: {
				type: "refund_result",
				data: {
					refund_id: refundId,
					provider: PROVIDER,
					provider_account_id: PROVIDER_ACCOUNT_ID,
					provider_event_id: eventId,
					provider_event_payload_hash: sha256(raw),
					result_code: 0,
					result_description: raw.Result.ResultDesc,
					provider_transaction_id: raw.Result.TransactionID,
					raw_callback: raw,
				},
			},
			durationMs: [40, 200],
		});
	}
	const missingRefund = ids.refund(fakeUuid());
	addHistory({
		queue: "payment",
		name: `refund:initiate:${PROVIDER}`,
		jobId: `refund-init-${missingRefund}`,
		data: {
			type: "refund_initiation",
			data: {
				refund_id: missingRefund,
				provider: PROVIDER,
				provider_account_id: PROVIDER_ACCOUNT_ID,
			},
		},
		durationMs: [4, 30],
		failures: Array.from({ length: 3 }, () => ({
			error: "Error" as const,
			message: `Refund ${missingRefund} not found`,
		})),
		final: "failed",
	});

	addSweepRuns(
		"payment-status-poll",
		36,
		[20, 800],
		() => {
			const candidates = chance(0.7) ? 0 : int(1, 4);
			const errored = candidates > 0 && chance(0.15) ? 1 : 0;
			return { candidates, polled: candidates - errored, errored };
		},
		PG_TIMEOUT,
	);
	addSweepRuns("refund-status-sweep", 12, [15, 400], () => {
		const candidates = chance(0.8) ? 0 : int(1, 2);
		return { candidates, queried: candidates, queryFailed: 0, errored: 0 };
	});
	addSweepRuns("ledger-conservation-check", 12, [80, 900], () => ({
		violations: 0,
	}));
	addSweepRuns("checkout-session-expiry-sweep", 12, [15, 400], () => {
		const due = chance(0.7) ? 0 : int(1, 3);
		return { due, expired: due, deferred: 0 };
	});

	for (const row of rows.filter(
		(entry) => entry.status === "REQUIRES_CONFIRMATION",
	)) {
		live.push({
			queue: "payment",
			name: `payment:initiate:${PROVIDER}`,
			jobId: `pay-init-${ids.paymentIntent(row.id)}`,
			data: initiationData(row),
			ageMs: int(1, 4) * MINUTE_MS,
		});
	}
	for (const row of rows.filter(
		(entry) =>
			["PROCESSING", "REQUIRES_ACTION"].includes(entry.status) &&
			entry.provider_transaction_id,
	)) {
		live.push({
			queue: "payment",
			...callbackFor(row, true),
			priority: 1,
			ageMs: int(5, 50) * 1000,
		});
		if (row.status === "PROCESSING") {
			live.push({
				queue: "payment",
				name: `payment:status_check:${PROVIDER}`,
				jobId: `sc-${ids.paymentIntent(row.id)}-${anchor}`,
				data: statusCheckData(row, 1),
				delayMs: 30_000,
			});
		}
	}
};

const invoiceEmailData = (row: InvoiceRow) => ({
	invoice_id: ids.invoice(row.id),
	invoice_number: row.number,
	amount_due: row.amount_due,
	payment_link:
		row.collection_method === "SEND_INVOICE" && row.payment_token
			? `${BASE_URL}/pay/${row.payment_token}`
			: undefined,
	due_date: row.due_date ? unixSeconds(row.due_date.getTime()) : undefined,
});

const planInvoices = (rows: InvoiceRow[]) => {
	const finalized = rows.filter((row) => row.status !== "DRAFT");
	for (const row of finalized.slice(0, 50)) {
		addHistory({
			queue: "invoice",
			name: "invoice:finalize",
			jobId: `inv-fin-${ids.invoice(row.id)}`,
			data: { type: "finalize", data: { invoice_id: ids.invoice(row.id) } },
			durationMs: [40, 300],
			failures: chance(0.05) ? [PG_TIMEOUT] : [],
		});
	}
	for (let index = 0; index < 2; index += 1) {
		const missing = ids.invoice(fakeUuid());
		addHistory({
			queue: "invoice",
			name: "invoice:finalize",
			jobId: `inv-fin-${missing}`,
			data: { type: "finalize", data: { invoice_id: missing } },
			durationMs: [4, 30],
			failures: Array.from({ length: 3 }, () => ({
				error: "Error" as const,
				message: `Invoice ${missing} not found`,
			})),
			final: "failed",
		});
	}
	const charged = rows.filter(
		(row) =>
			row.collection_method === "CHARGE_AUTOMATICALLY" && row.status === "PAID",
	);
	for (const row of charged.slice(0, 35)) {
		addHistory({
			queue: "invoice",
			name: "invoice:auto_charge",
			jobId: `inv-ac-${ids.invoice(row.id)}`,
			data: {
				type: "auto_charge",
				data: {
					invoice_id: ids.invoice(row.id),
					payment_intent_id: row.payment_intent_id
						? ids.paymentIntent(row.payment_intent_id)
						: undefined,
				},
			},
			durationMs: [400, 2_200],
			failures: chance(0.08) ? [PROVIDER_UNAVAILABLE] : [],
		});
	}
	const openCharged = rows.filter(
		(row) =>
			row.collection_method === "CHARGE_AUTOMATICALLY" && row.status === "OPEN",
	);
	const [noPhone, ...pendingCharges] = openCharged;
	if (noPhone) {
		const message = `Customer ${ids.customer(noPhone.customer_id)} has no phone number — cannot auto-charge invoice ${ids.invoice(noPhone.id)}`;
		addHistory({
			queue: "invoice",
			name: "invoice:auto_charge",
			jobId: `inv-ac-${ids.invoice(noPhone.id)}`,
			data: {
				type: "auto_charge",
				data: { invoice_id: ids.invoice(noPhone.id) },
			},
			durationMs: [10, 60],
			failures: Array.from({ length: 3 }, () => ({
				error: "Error" as const,
				message,
			})),
			final: "failed",
		});
	}
	for (const row of rows.filter((entry) => entry.status === "VOID")) {
		addHistory({
			queue: "invoice",
			name: "invoice:void",
			jobId: `inv-void-${ids.invoice(row.id)}`,
			data: {
				type: "void",
				data: {
					invoice_id: ids.invoice(row.id),
					reason: "Customer requested cancellation",
				},
			},
			durationMs: [30, 150],
		});
	}
	addSweepRuns("invoice-auto-finalize-check", 18, [10, 200], () => {
		const due = chance(0.75) ? 0 : int(1, 3);
		return { due, enqueued: due };
	});
	addSweepRuns("invoice-dunning-sweep", 10, [20, 400], () => {
		const scanned = int(0, 6);
		const reminded = Math.min(scanned, int(0, 2));
		const uncollectible = scanned - reminded > 0 && chance(0.2) ? 1 : 0;
		return {
			scanned,
			processed: reminded + uncollectible,
			reminded,
			uncollectible,
			deferred: 0,
		};
	});

	for (const row of rows.filter((entry) => entry.status === "DRAFT")) {
		live.push({
			queue: "invoice",
			name: "invoice:finalize",
			jobId: `inv-fin-${ids.invoice(row.id)}`,
			data: { type: "finalize", data: { invoice_id: ids.invoice(row.id) } },
			ageMs: int(1, 9) * MINUTE_MS,
		});
	}
	for (const row of pendingCharges) {
		live.push({
			queue: "invoice",
			name: "invoice:auto_charge",
			jobId: `inv-ac-${ids.invoice(row.id)}`,
			data: { type: "auto_charge", data: { invoice_id: ids.invoice(row.id) } },
			ageMs: int(1, 9) * MINUTE_MS,
		});
	}
	const emailed = rows.filter(
		(row) => row.customer_email && row.status !== "DRAFT",
	);
	for (const row of emailed.slice(0, 6)) {
		const type = row.status === "PAID" ? "invoice.paid" : "invoice.finalized";
		const customerId = ids.customer(row.customer_id);
		live.push({
			queue: "email",
			name: `email:${type}`,
			jobId: `email-${type}-${customerId}-${fakeUuid()}`,
			data: {
				type,
				to: row.customer_email ?? "",
				customer_id: customerId,
				data:
					type === "invoice.paid"
						? {
								invoice_id: ids.invoice(row.id),
								invoice_number: row.number,
								amount_paid: row.amount_paid,
							}
						: invoiceEmailData(row),
			},
			ageMs: int(2, 90) * MINUTE_MS,
		});
	}
	const reminders = rows.filter(
		(row) =>
			row.status === "OPEN" &&
			row.collection_method === "SEND_INVOICE" &&
			row.customer_email &&
			row.payment_token,
	);
	for (const row of reminders.slice(0, 3)) {
		const customerId = ids.customer(row.customer_id);
		const delayMs = int(6, 72) * HOUR_MS;
		live.push({
			queue: "email",
			name: "email:invoice.reminder",
			jobId: `email-invoice.reminder-${customerId}-${fakeUuid()}`,
			data: {
				type: "invoice.reminder",
				to: row.customer_email ?? "",
				customer_id: customerId,
				data: {
					invoice_id: ids.invoice(row.id),
					invoice_number: row.number,
					amount_due: row.amount_due,
					payment_link: `${BASE_URL}/pay/${row.payment_token}`,
					due_date: unixSeconds(anchor + delayMs + 3 * DAY_MS),
					stage: "upcoming",
				},
			},
			delayMs,
		});
	}
};

const planSubscriptions = (rows: SubscriptionRow[], invoices: InvoiceRow[]) => {
	const active = rows.filter((row) => row.status === "ACTIVE");
	for (const row of active.slice(0, 25)) {
		const job: JobSpec = {
			queue: "subscription",
			name: "subscription:renewal",
			jobId: "",
			data: {},
			durationMs: [60, 600],
			failures: chance(0.05) ? [PG_TIMEOUT] : [],
		};
		addHistory(job);
		const placed = history.at(-1);
		if (placed) {
			const periodEnd = new Date(
				Math.floor(placed.timestamp / 1000) * 1000,
			).toISOString();
			placed.jobId = `sub-renew-${ids.subscription(row.id)}-${unixSeconds(Date.parse(periodEnd))}`;
			placed.data = {
				type: "renewal",
				data: {
					subscription_id: ids.subscription(row.id),
					period_end: periodEnd,
				},
			};
		}
	}
	for (const row of rows
		.filter((entry) => entry.trial_end && entry.status !== "TRIALING")
		.slice(0, 4)) {
		addHistory({
			queue: "subscription",
			name: "subscription:trial_end",
			jobId: `sub-trial-${ids.subscription(row.id)}`,
			data: {
				type: "trial_end",
				data: { subscription_id: ids.subscription(row.id) },
			},
			durationMs: [60, 400],
		});
	}
	const dunningInvoiceFor = (row: SubscriptionRow) =>
		invoices.find(
			(invoice) =>
				invoice.subscription_id === row.id && invoice.status === "OPEN",
		) ?? invoices.find((invoice) => invoice.subscription_id === row.id);
	for (const row of rows.filter((entry) => entry.status === "PAST_DUE")) {
		const invoice = dunningInvoiceFor(row);
		if (!invoice) continue;
		const dunning = (attempt: number) => ({
			type: "dunning",
			data: {
				subscription_id: ids.subscription(row.id),
				invoice_id: ids.invoice(invoice.id),
				attempt,
				max_attempts: 4,
			},
		});
		addHistory({
			queue: "subscription",
			name: "subscription:dunning",
			jobId: `sub-dun-${row.id}-${invoice.id}-1`,
			data: dunning(1),
			durationMs: [400, 2_000],
		});
		live.push({
			queue: "subscription",
			name: "subscription:dunning",
			jobId: `sub-dun-${row.id}-${invoice.id}-2`,
			data: dunning(2),
			delayMs: int(30, 70) * HOUR_MS,
		});
		live.push({
			queue: "email",
			name: "email:invoice.payment_failed",
			jobId: `email-invoice.payment_failed-${ids.customer(row.customer_id)}-${fakeUuid()}`,
			data: {
				type: "invoice.payment_failed",
				to: row.email,
				customer_id: ids.customer(row.customer_id),
				data: {
					subscription_id: ids.subscription(row.id),
					invoice_id: ids.invoice(invoice.id),
					attempt: 1,
					max_attempts: 4,
				},
			},
			ageMs: int(5, 120) * MINUTE_MS,
		});
	}
	for (const row of rows.filter((entry) => entry.status === "CANCELED")) {
		addHistory({
			queue: "subscription",
			name: "subscription:cancel",
			jobId: `sub-cancel-${ids.subscription(row.id)}`,
			data: {
				type: "cancel",
				data: {
					subscription_id: ids.subscription(row.id),
					reason: pick([
						"too_expensive",
						"switched_service",
						"unused",
						"customer_request",
					]),
					cancel_at_period_end: chance(0.5),
				},
			},
			durationMs: [80, 500],
		});
	}
	for (const row of rows.filter((entry) =>
		["INCOMPLETE", "UNPAID"].includes(entry.status),
	)) {
		const atPeriodEnd = chance(0.5);
		addHistory({
			queue: "subscription",
			name: "subscription:cancel",
			jobId: `sub-cancel-${ids.subscription(row.id)}`,
			data: {
				type: "cancel",
				data: {
					subscription_id: ids.subscription(row.id),
					reason: "customer_request",
					cancel_at_period_end: atPeriodEnd,
				},
			},
			durationMs: [30, 200],
			failures: [
				{
					error: "Unrecoverable",
					message: `Subscription '${ids.subscription(row.id)}' is '${row.status}' and cannot be canceled ${atPeriodEnd ? "at period end" : "now"}`,
				},
			],
			final: "failed",
		});
	}
	for (const row of rows.filter((entry) => entry.status === "PAUSED")) {
		addHistory({
			queue: "subscription",
			name: "subscription:pause",
			jobId: `sub-pause-${ids.subscription(row.id)}`,
			data: {
				type: "pause",
				data: { subscription_id: ids.subscription(row.id) },
			},
			durationMs: [60, 300],
		});
	}
	const resumed = active.at(-1);
	if (resumed) {
		addHistory({
			queue: "subscription",
			name: "subscription:resume",
			jobId: `sub-resume-${ids.subscription(resumed.id)}`,
			data: {
				type: "resume",
				data: { subscription_id: ids.subscription(resumed.id) },
			},
			durationMs: [60, 300],
		});
	}
	const dueChecks = () => {
		const due = chance(0.8) ? 0 : int(1, 2);
		return { due, enqueued: due };
	};
	addSweepRuns("subscription-renewal-check", 16, [10, 250], dueChecks);
	addSweepRuns("subscription-trial-end-check", 12, [10, 200], dueChecks);
	addSweepRuns("subscription-resume-check", 10, [10, 200], dueChecks);
	addSweepRuns("dunning-retry-check", 8, [10, 250], dueChecks);
	addSweepRuns("benefit-fulfillment-sweep", 8, [15, 300], () => {
		const scanned = int(0, 5);
		const redriven = Math.min(scanned, int(0, 1));
		return { scanned, redriven, failed: 0, retried: redriven };
	});

	for (const row of active.slice(0, 6)) {
		const delayMs = int(2, 160) * HOUR_MS;
		const periodEnd = new Date(
			Math.floor((anchor + delayMs) / 1000) * 1000,
		).toISOString();
		live.push({
			queue: "subscription",
			name: "subscription:renewal",
			jobId: `sub-renew-${ids.subscription(row.id)}-${unixSeconds(Date.parse(periodEnd))}`,
			data: {
				type: "renewal",
				data: {
					subscription_id: ids.subscription(row.id),
					period_end: periodEnd,
				},
			},
			delayMs,
		});
	}
	for (const row of rows.filter((entry) => entry.status === "TRIALING")) {
		const delayMs = int(12, 140) * HOUR_MS;
		const trialEnd = new Date(anchor + delayMs).toISOString();
		live.push({
			queue: "subscription",
			name: "subscription:trial_end",
			jobId: `sub-trial-${ids.subscription(row.id)}`,
			data: {
				type: "trial_end",
				data: { subscription_id: ids.subscription(row.id) },
			},
			delayMs,
		});
		live.push({
			queue: "email",
			name: "email:subscription.trial_ending",
			jobId: `email-subscription.trial_ending-${ids.customer(row.customer_id)}-${fakeUuid()}`,
			data: {
				type: "subscription.trial_ending",
				to: row.email,
				customer_id: ids.customer(row.customer_id),
				data: {
					trial_end: trialEnd,
					subscription_id: ids.subscription(row.id),
				},
			},
			delayMs: Math.max(HOUR_MS, delayMs - 3 * DAY_MS),
		});
	}
};

const openQueue = (key: QueueKey, connection: ConnectionOptions) =>
	new Queue(QUEUES[key].name, {
		connection,
		defaultJobOptions: {
			attempts: QUEUES[key].attempts,
			backoff: QUEUES[key].backoff,
			...RETENTION,
		},
	});

const openQueues = (
	connection: ConnectionOptions,
): Record<QueueKey, Queue> => ({
	webhook: openQueue("webhook", connection),
	payment: openQueue("payment", connection),
	invoice: openQueue("invoice", connection),
	subscription: openQueue("subscription", connection),
	email: openQueue("email", connection),
});

const addInChunks = async (
	queue: Queue,
	jobs: { name: string; data: JsonObject; opts: JobsOptions }[],
) => {
	for (let start = 0; start < jobs.length; start += 100) {
		await queue.addBulk(jobs.slice(start, start + 100));
	}
};

/** Runs the history through one throwaway worker per queue, retrying instantly so the seed settles in seconds. */
const runHistory = async (
	queues: Record<QueueKey, Queue>,
	connection: ConnectionOptions,
) => {
	const byId = new Map(history.map((job) => [job.jobId, job]));
	if (byId.size !== history.length)
		throw new Error("Seeded history repeats a jobId");
	for (const key of QUEUE_KEYS) {
		await addInChunks(
			queues[key],
			history.flatMap((job) =>
				job.queue === key
					? [
							{
								name: job.name,
								data: job.data,
								opts: {
									jobId: job.jobId,
									priority: job.priority,
									backoff: { type: "custom" },
								},
							},
						]
					: [],
			),
		);
	}
	const workers = QUEUE_KEYS.map(
		(key) =>
			new Worker(
				QUEUES[key].name,
				async (job: Job) => {
					const plan = byId.get(job.id ?? "");
					if (!plan) throw new Error(`Unplanned job ${job.id}`);
					const failure = plan.failures[job.attemptsMade];
					if (failure) throw toError(failure);
					return plan.returnvalue;
				},
				{
					connection,
					concurrency: 50,
					settings: {
						backoffStrategy: (attemptsMade: number, _type, _error, job) => {
							const plan = byId.get(job?.id ?? "");
							return plan?.final === "retrying" &&
								attemptsMade >= plan.failures.length
								? (plan.retryInMs ?? 0)
								: 0;
						},
					},
				},
			),
	);
	const deadline = Date.now() + SETTLE_TIMEOUT_MS;
	for (const key of QUEUE_KEYS) {
		const expectedDelayed = history.filter(
			(job) => job.queue === key && job.final === "retrying",
		).length;
		for (;;) {
			const counts = await queues[key].getJobCounts(
				"wait",
				"active",
				"prioritized",
				"delayed",
			);
			const pending =
				(counts.wait ?? 0) + (counts.active ?? 0) + (counts.prioritized ?? 0);
			if (pending === 0 && counts.delayed === expectedDelayed) break;
			if (Date.now() > deadline) {
				throw new Error(
					`${QUEUES[key].name} did not settle: ${JSON.stringify(counts)}`,
				);
			}
			await sleep(100);
		}
	}
	await Promise.all(workers.map((worker) => worker.close()));
};

/** Rewrites the wall-clock stamps BullMQ wrote with the planned ones, keeping job hashes and state zsets in step. */
const backdate = async (queues: Record<QueueKey, Queue>, redis: Redis) => {
	for (const key of QUEUE_KEYS) {
		const queue = queues[key];
		const pipeline = redis.pipeline();
		const jobs = history.filter((job) => job.queue === key);
		const stored = await Promise.all(
			jobs.map((job) => redis.hget(queue.toKey(job.jobId), "opts")),
		);
		for (const [index, job] of jobs.entries()) {
			const jobKey = queue.toKey(job.jobId);
			// SAFETY: BullMQ writes `opts` as the JSON of the job's options object, and every job here was just added.
			const opts = JSON.parse(stored[index] ?? "{}") as JsonObject;
			opts.backoff = QUEUES[key].backoff;
			if (job.scheduler) {
				opts.repeat = { every: job.scheduler.every };
				opts.prevMillis = job.timestamp;
				pipeline.hset(jobKey, "rjk", job.scheduler.key);
			}
			pipeline.hset(jobKey, {
				opts: JSON.stringify(opts),
				timestamp: String(job.timestamp),
				processedOn: String(job.processedOn),
			});
			if (job.finishedOn !== null) {
				pipeline.hset(jobKey, "finishedOn", String(job.finishedOn));
				pipeline.zadd(queue.toKey(job.final), "XX", job.finishedOn, job.jobId);
			}
		}
		await pipeline.exec();
	}
};

const addLive = async (queues: Record<QueueKey, Queue>, redis: Redis) => {
	for (const key of QUEUE_KEYS) {
		const jobs = live.filter((job) => job.queue === key);
		await addInChunks(
			queues[key],
			jobs.map((job) => ({
				name: job.name,
				data: job.data,
				opts: { jobId: job.jobId, priority: job.priority, delay: job.delayMs },
			})),
		);
		const pipeline = redis.pipeline();
		for (const job of jobs) {
			if (job.ageMs !== undefined) {
				pipeline.hset(
					queues[key].toKey(job.jobId),
					"timestamp",
					String(anchor - job.ageMs),
				);
			}
		}
		await pipeline.exec();
	}
};

const registerSchedulers = async (queues: Record<QueueKey, Queue>) => {
	for (const scheduler of SCHEDULERS) {
		await queues[scheduler.queue].upsertJobScheduler(
			scheduler.key,
			{ every: scheduler.every },
			{
				name: scheduler.name,
				data: { type: scheduler.type },
				opts: { removeOnComplete: true, removeOnFail: { count: 100 } },
			},
		);
	}
};

const printSummary = async (queues: Record<QueueKey, Queue>) => {
	const states = [
		"completed",
		"failed",
		"delayed",
		"prioritized",
		"wait",
		"paused",
	] as const;
	console.log(`seeded jobs (history up to ${new Date(anchor).toISOString()})`);
	console.log(
		`  ${"queue".padEnd(28)}${states.map((state) => state.padStart(12)).join("")}${"schedulers".padStart(12)}  oldest finished`,
	);
	let total = 0;
	for (const key of QUEUE_KEYS) {
		const queue = queues[key];
		const counts = await queue.getJobCounts(...states);
		const schedulers = await queue.getJobSchedulersCount();
		const finished = history.flatMap((job) =>
			job.queue === key && job.finishedOn !== null ? [job.finishedOn] : [],
		);
		const oldest = finished.length
			? `${((anchor - Math.min(...finished)) / DAY_MS).toFixed(1)}d ago`
			: "–";
		const paused = (await queue.isPaused()) ? " (paused)" : "";
		total += states.reduce((sum, state) => sum + (counts[state] ?? 0), 0);
		console.log(
			`  ${(queue.name + paused).padEnd(28)}${states.map((state) => String(counts[state] ?? 0).padStart(12)).join("")}${String(schedulers).padStart(12)}  ${oldest}`,
		);
	}
	console.log(`  total jobs ${total}`);
};

const main = async () => {
	const url = process.env.REDIS_URL ?? REDIS_URL;
	// BullMQ ships its own ioredis major, so it opens its own connections from the URL.
	const connection: ConnectionOptions = { url };
	const redis = new Redis(url);
	const rows = await readRows();
	planWebhooks(rows.deliveries);
	planPayments(rows.paymentIntents, rows.refunds);
	planInvoices(rows.invoices);
	planSubscriptions(rows.subscriptions, rows.invoices);

	const queues = openQueues(connection);
	try {
		for (const key of QUEUE_KEYS) {
			await queues[key].obliterate({ force: true });
			await queues[key].resume();
		}
		await runHistory(queues, connection);
		await backdate(queues, redis);
		await addLive(queues, redis);
		await registerSchedulers(queues);
		// The fixture configures no email adapter, so Senly would start no email worker either.
		await queues.email.pause();
		await printSummary(queues);
	} finally {
		await Promise.all(QUEUE_KEYS.map((key) => queues[key].close()));
		await redis.quit();
		await pool.end();
	}
};

await main();
