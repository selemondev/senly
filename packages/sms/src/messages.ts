import { smsDelivery, smsSendResult, SmsBusyError } from "./contract.js";
import { deadline, pool, report, waitFor } from "./execution.js";
import {
	merge,
	pending,
	providerId,
	receipt,
	reload,
	retryTime,
} from "./lifecycle.js";
import type { Registry } from "./registry.js";
import { smsId, type SmsStorage, type StoredSms } from "./storage.js";

type Lookup = { refresh?: boolean; signal?: AbortSignal };
type Receipt = ReturnType<typeof receipt> | null;
type Flight = {
	result: Promise<Receipt>;
	timer: ReturnType<typeof deadline>;
	readers: number;
};
export function messages(
	storage: SmsStorage,
	routes: Registry,
	policy: {
		concurrency: number;
		queueLimit: number;
		timeoutMs: number;
		lookupCacheMs: number;
		retry: { delayMs: number };
	},
	prune: () => Promise<number>,
) {
	const run = pool(policy.concurrency, policy.queueLimit);
	const remote = pool(policy.concurrency, 0);
	const flights = new Map<string, Flight>();
	const recent = new Map<string, number>();
	function remember(id: string) {
		if (!policy.lookupCacheMs) return;
		recent.delete(id);
		if (recent.size >= 1024) {
			const oldest = recent.keys().next();
			if (!oldest.done) recent.delete(oldest.value);
		}
		recent.set(id, Date.now() + policy.lookupCacheMs);
	}
	async function update(id: string, signal: AbortSignal, reconcile: boolean) {
		const row = await storage.read(id);
		if (!row) return null;
		if (!pending(row.state)) return receipt(row);
		const transport = routes.forRecord(row)?.transport;
		if (!transport) return receipt(row);
		const sid = providerId(row.state);
		try {
			if (sid && transport.getDelivery) {
				const lookup = transport.getDelivery.bind(transport);
				const result = await waitFor(
					remote(signal, () => lookup(sid, signal)),
					signal,
				);
				if (
					result &&
					!(await merge(storage, row, {
						type: "delivery",
						delivery: smsDelivery.parse(result),
					}))
				)
					throw new Error(
						"The delivery report conflicts with the stored message.",
					);
				remember(id);
			} else if (
				!sid &&
				reconcile &&
				transport.reconcile &&
				(row.state.type === "unknown" ||
					(row.deadlineAt ?? row.startedAt + policy.timeoutMs) <= Date.now())
			) {
				const check = transport.reconcile.bind(transport);
				const result = smsSendResult.parse(
					await waitFor(
						remote(signal, () =>
							check({ id, attemptId: row.attemptId }, signal),
						),
						signal,
					),
				);
				if (
					!(await merge(storage, row, {
						type: "result",
						result,
						retryAt: retryTime(row, result, policy.retry.delayMs),
					}))
				)
					throw new Error(
						"The reconciliation conflicts with the stored message.",
					);
			} else return receipt(row);
		} catch (error) {
			const latest = await reload(storage, id);
			if (!pending(latest.state)) return receipt(latest);
			report(
				"sms.lookup",
				row.provider,
				"SMS_LOOKUP_FAILED",
				"The delivery lookup failed. Retry the lookup with the same message ID.",
			);
			if (signal.aborted || error instanceof SmsBusyError) throw error;
			throw new Error(
				"Cannot confirm SMS delivery. Retry the lookup with the same message ID.",
			);
		}
		return receipt(await reload(storage, id));
	}
	async function local(id: string, signal?: AbortSignal) {
		const timer = deadline(policy.timeoutMs, signal);
		try {
			return await waitFor(
				run(timer.signal, () => storage.read(id)),
				timer.signal,
			);
		} finally {
			timer.clear();
		}
	}
	async function read(
		id: string,
		{ refresh, signal }: Lookup,
		reconcile: boolean,
	): Promise<Receipt> {
		smsId.parse(id);
		signal?.throwIfAborted();
		if (
			refresh === false ||
			(!refresh && !flights.has(id) && (recent.get(id) ?? 0) > Date.now())
		) {
			const row = await local(id, signal);
			return row ? receipt(row) : null;
		}
		const key = reconcile ? "reconcile:" + id : id;
		let flight = flights.get(key);
		if (!flight) {
			if (flights.size >= policy.concurrency + policy.queueLimit)
				throw new SmsBusyError();
			const timer = deadline(policy.timeoutMs);
			const result = waitFor(
				run(timer.signal, () => update(id, timer.signal, reconcile)),
				timer.signal,
			).finally(() => {
				timer.clear();
				flights.delete(key);
			});
			flight = { timer, result, readers: 0 };
			flights.set(key, flight);
		}
		flight.readers++;
		try {
			return await waitFor(flight.result, signal);
		} finally {
			if (--flight.readers === 0 && signal?.aborted) flight.timer.abort();
		}
	}
	function summarize(
		item: Pick<
			StoredSms,
			| "provider"
			| "attemptId"
			| "startedAt"
			| "completedAt"
			| "state"
			| "retryAt"
		>,
	) {
		const { provider, attemptId, startedAt, completedAt, state, retryAt } =
			item;
		return { provider, attemptId, startedAt, completedAt, state, retryAt };
	}
	return {
		retrieve: (id: string, options: Lookup = {}) => read(id, options, false),
		reconcile: (id: string, signal?: AbortSignal) =>
			read(id, { refresh: true, signal }, true),
		async attempts(id: string) {
			const row = await local(smsId.parse(id));
			return row
				? {
						createdAt: row.createdAt,
						updatedAt: row.updatedAt,
						attempts: [...row.history.map(summarize), summarize(row)],
					}
				: null;
		},
		prune,
	};
}
