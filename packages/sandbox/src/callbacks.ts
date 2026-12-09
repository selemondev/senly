import type { StkCallbackBody } from "./prompt";

export const SAFARICOM_CALLBACK_IP = "196.201.214.200";

/** Sends one callback request; the default is the global `fetch`. */
export type Deliver = (request: Request) => Promise<Response>;

export type CallbackState = "queued" | "delivered" | "failed" | "dropped";

export interface CallbackAttempt {
	at: string;
	status: number | null;
	error: string | null;
}

export type CallbackJsonValue =
	| string
	| number
	| boolean
	| null
	| readonly CallbackJsonValue[]
	| { readonly [key: string]: CallbackJsonValue | undefined };

export type CallbackPayload =
	| StkCallbackBody
	| { readonly [key: string]: CallbackJsonValue | undefined };

/** One callback the sandbox owes a merchant, with every delivery attempt. */
export interface CallbackRecord {
	id: number;
	checkoutRequestId: string;
	url: string;
	body: CallbackPayload;
	state: CallbackState;
	attempts: CallbackAttempt[];
}

export interface CallbackQueue {
	send(checkoutRequestId: string, url: string, body: CallbackPayload): void;
	drop(checkoutRequestId: string, url: string, body: CallbackPayload): void;
	list(): readonly CallbackRecord[];
	idle(): Promise<void>;
	reset(): void;
}

const pause = (ms: number, signal: AbortSignal): Promise<void> => {
	const { promise, resolve } = Promise.withResolvers<void>();
	if (signal.aborted) return Promise.resolve();
	const done = () => {
		clearTimeout(timer);
		signal.removeEventListener("abort", done);
		resolve();
	};
	const timer = setTimeout(done, ms);
	signal.addEventListener("abort", done, { once: true });
	return promise;
};

const attemptOnce = async (
	deliver: Deliver,
	record: CallbackRecord,
): Promise<Omit<CallbackAttempt, "at">> => {
	try {
		const response = await deliver(
			new Request(record.url, {
				method: "POST",
				headers: {
					"content-type": "application/json",
					"x-forwarded-for": SAFARICOM_CALLBACK_IP,
				},
				body: JSON.stringify(record.body),
			}),
		);
		await response.body?.cancel();
		return {
			status: response.status,
			error: response.ok ? null : `HTTP ${response.status}`,
		};
	} catch (cause) {
		return {
			status: null,
			error: cause instanceof Error ? cause.message : String(cause),
		};
	}
};

export const createCallbackQueue = (config: {
	deliver: Deliver;
	now: () => Date;
	retryDelaysMs: readonly number[];
}): CallbackQueue => {
	let records: CallbackRecord[] = [];
	let stop = new AbortController();
	let nextId = 1;
	const inFlight = new Set<Promise<void>>();

	const record = (
		checkoutRequestId: string,
		url: string,
		body: CallbackPayload,
		state: CallbackState,
	): CallbackRecord => {
		const entry: CallbackRecord = {
			id: nextId,
			checkoutRequestId,
			url,
			body,
			state,
			attempts: [],
		};
		nextId += 1;
		records.push(entry);
		return entry;
	};

	const run = async (entry: CallbackRecord, signal: AbortSignal) => {
		await pause(0, signal);
		for (const delay of [0, ...config.retryDelaysMs]) {
			if (delay > 0) await pause(delay, signal);
			if (signal.aborted) return;
			const at = config.now().toISOString();
			const outcome = await attemptOnce(config.deliver, entry);
			entry.attempts.push({ at, ...outcome });
			if (outcome.error === null) {
				entry.state = "delivered";
				return;
			}
		}
		entry.state = "failed";
	};

	return {
		send: (checkoutRequestId, url, body) => {
			const delivery = run(
				record(checkoutRequestId, url, body, "queued"),
				stop.signal,
			);
			inFlight.add(delivery);
			void delivery.finally(() => inFlight.delete(delivery));
		},
		drop: (checkoutRequestId, url, body) => {
			record(checkoutRequestId, url, body, "dropped");
		},
		list: () => records,
		idle: async () => {
			while (inFlight.size > 0) await Promise.all(inFlight);
		},
		reset: () => {
			stop.abort();
			stop = new AbortController();
			records = [];
		},
	};
};
