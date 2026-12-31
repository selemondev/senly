import { setTimeout as delay } from "node:timers/promises";

import { uuidv7 } from "uuidv7";

import {
	smsMessage,
	smsSendResult,
	SmsBusyError,
	type SmsMessage,
	type SmsSendResult,
} from "./contract.js";
import { deadline, pool, report, waitFor } from "./execution.js";
import {
	begin,
	merge,
	nextAttempt,
	reload,
	retryTime,
	submission,
} from "./lifecycle.js";
import { digest, type Connection, type Registry } from "./registry.js";
import type { SmsStorage, StoredSms } from "./storage.js";

type Progress = { row?: StoredSms };
type Submission = ReturnType<typeof submission>;
type Policy = {
	concurrency: number;
	queueLimit: number;
	timeoutMs: number;
	failover: boolean;
	retry: { attempts: number; delayMs: number };
};
function checkFingerprint(previous: string, current: string) {
	if (previous !== current)
		throw new Error(
			"The same idempotency key cannot identify different messages.",
		);
}
export function sender(storage: SmsStorage, routes: Registry, policy: Policy) {
	const run = pool(policy.concurrency, policy.queueLimit);
	const transports = new Map<Connection, ReturnType<typeof pool>>();
	const active = new Map<
		string,
		{ fingerprint: string; result: Promise<Submission> }
	>();
	async function dispatch(
		row: StoredSms,
		connection: Connection,
		input: SmsMessage,
		signal: AbortSignal,
	): Promise<SmsSendResult> {
		if (signal.aborted || (row.deadlineAt ?? Infinity) <= Date.now())
			return { type: "not_sent", reason: "canceled" };
		const submit = transports.get(connection) ?? pool(policy.concurrency, 0);
		transports.set(connection, submit);
		let invoked = false;
		const response = submit(signal, async () => {
			invoked = true;
			return smsSendResult.parse(
				await connection.transport.send(
					{ ...input, id: row.id, attemptId: row.attemptId },
					signal,
				),
			);
		});
		try {
			return await waitFor(response, signal);
		} catch (error) {
			if (invoked && signal.aborted) {
				void response
					.then(
						async (result) => {
							if (result.type === "unknown" && !result.providerMessageId)
								return;
							await save(row, result);
						},
						() => {},
					)
					.catch(() =>
						report(
							"sms.send",
							row.provider,
							"SMS_LATE_RESPONSE_FAILED",
							"Could not record the late SMS response.",
						),
					);
			}
			if (!invoked)
				return {
					type: "not_sent",
					reason: signal.aborted ? "canceled" : "unavailable",
				};
			const code = signal.aborted
				? "SMS_SEND_INTERRUPTED"
				: error instanceof Error && error.name === "ZodError"
					? "SMS_INVALID_RESPONSE"
					: "SMS_SEND_UNCONFIRMED";
			report(
				"sms.send",
				row.provider,
				code,
				"Submission was not confirmed. Reconcile the attempt before retrying.",
			);
			return { type: "unknown" };
		}
	}
	async function save(row: StoredSms, result: SmsSendResult) {
		const retryAt = retryTime(row, result, policy.retry.delayMs);
		const saved = await merge(storage, row, {
			type: "result",
			result,
			retryAt,
		});
		if (!saved)
			throw new Error("The SMS response conflicts with the stored attempt.");
		return saved;
	}
	async function submit(
		input: SmsMessage,
		keyHash: string,
		fingerprint: string,
		signal: AbortSignal,
		expires: number,
		progress: Progress,
	): Promise<Submission> {
		let existing = await storage.findByKey(keyHash);
		const recipientHash = digest(input.to);
		if (existing) checkFingerprint(existing.fingerprint, fingerprint);
		for (let round = 1; ; round++) {
			if (
				existing &&
				existing.state.type !== "claimed" &&
				existing.state.type !== "not_sent"
			)
				return submission(existing);
			const { first, rest } = routes.resolve(input.to);
			const candidates = policy.failover ? [first, ...rest] : [first];
			let earliest = Infinity;
			for (const connection of candidates) {
				const matches = (item: Pick<StoredSms, "provider" | "accountScope">) =>
					item.provider === connection.binding.provider &&
					item.accountScope === connection.binding.accountScope;
				const previous =
					existing &&
					(matches(existing) ? existing : existing.history.findLast(matches));
				if (previous?.retryAt && previous.retryAt > Date.now()) {
					earliest = Math.min(earliest, previous.retryAt);
					continue;
				}
				signal.throwIfAborted();
				const now = Date.now();
				const claimed: StoredSms = existing
					? nextAttempt(existing, connection.binding, recipientHash, now)
					: {
							id: "sms_" + uuidv7(),
							keyHash,
							fingerprint,
							recipientHash,
							version: 0,
							createdAt: now,
							updatedAt: now,
							history: [],
							...begin(connection.binding, now),
						};
				const won = existing
					? await storage.compareAndSet(existing.version, claimed)
					: await storage.insert(claimed);
				if (!won) {
					const stored = await storage.findByKey(keyHash);
					if (!stored) throw new Error("The SMS claim is unavailable.");
					checkFingerprint(stored.fingerprint, fingerprint);
					return submission(stored);
				}
				const row = await storage.startDispatch(claimed, expires);
				if (!row) return submission(await reload(storage, claimed.id));
				if (row.state.type === "rejected") return submission(row);
				if (row.state.type !== "sending")
					throw new Error("Invalid SMS dispatch state.");
				progress.row = row;
				const current = await save(
					row,
					await dispatch(row, connection, input, signal),
				);
				progress.row = current;
				earliest = Math.min(earliest, current.retryAt ?? Infinity);
				if (
					current.state.type !== "not_sent" ||
					current.state.reason === "canceled" ||
					signal.aborted
				)
					return submission(current);
				existing = current;
			}
			if (!existing) throw new Error("No eligible SMS provider.");
			if (round >= policy.retry.attempts) return submission(existing, earliest);
			let wait = earliest - Date.now();
			if (earliest >= expires || wait > 2147483647)
				return submission(existing, earliest);
			while (wait > 0) {
				try {
					await delay(wait, undefined, { signal });
					wait = earliest - Date.now();
				} catch {
					return submission(existing);
				}
			}
			existing = await reload(storage, existing.id);
		}
	}
	return async (input: SmsMessage, parent?: AbortSignal) => {
		const message = Object.freeze(smsMessage.parse(input));
		const keyHash = digest(message.idempotencyKey);
		const fingerprint = digest(JSON.stringify([message.to, message.text]));
		const prior = active.get(keyHash);
		if (prior) {
			checkFingerprint(prior.fingerprint, fingerprint);
			return waitFor(prior.result, parent);
		}
		if (active.size >= policy.concurrency + policy.queueLimit)
			throw new SmsBusyError();
		const timer = deadline(policy.timeoutMs);
		const signal = parent
			? AbortSignal.any([timer.signal, parent])
			: timer.signal;
		const progress: Progress = {};
		const work = run(signal, () =>
			submit(message, keyHash, fingerprint, signal, timer.expires, progress),
		);
		async function bounded() {
			try {
				return await waitFor(work, timer.signal);
			} catch (error) {
				if (timer.signal.aborted && progress.row)
					return submission(progress.row);
				throw error;
			}
		}
		const result = bounded();
		active.set(keyHash, { fingerprint, result });
		try {
			return await result;
		} finally {
			timer.clear();
			active.delete(keyHash);
		}
	};
}
