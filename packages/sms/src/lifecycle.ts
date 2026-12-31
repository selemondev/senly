import { randomUUID } from "node:crypto";

import type { SmsDelivery, SmsSendResult } from "./contract.js";
import type { SmsStorage, StoredSms } from "./storage.js";

type State = StoredSms["state"];
type Binding = Pick<StoredSms, "provider" | "accountScope">;
type Change =
	| { type: "result"; result: SmsSendResult; retryAt?: number }
	| { type: "delivery"; delivery: SmsDelivery };

export function begin(binding: Binding, now: number) {
	return {
		...binding,
		attemptId: randomUUID(),
		startedAt: now,
		deadlineAt: undefined,
		completedAt: undefined,
		retryAt: undefined,
		state: { type: "claimed" as const },
	};
}

export function retryTime(
	row: StoredSms,
	result: SmsSendResult,
	delayMs: number,
) {
	if (result.type !== "not_sent" || result.reason === "canceled")
		return undefined;
	const count = row.history.filter(
		(item) =>
			item.provider === row.provider &&
			item.accountScope === row.accountScope &&
			item.retryAt !== undefined,
	).length;
	const backoff = Math.min(
		Math.max(delayMs, 3600000),
		delayMs * 2 ** Math.min(30, count),
	);
	return Math.min(
		Number.MAX_SAFE_INTEGER,
		Date.now() + Math.max(result.retryAfterMs ?? 0, backoff),
	);
}

export function nextAttempt(
	row: StoredSms,
	binding: Binding,
	recipientHash: string,
	now: number,
): StoredSms {
	const {
		provider,
		accountScope,
		attemptId,
		state,
		startedAt,
		deadlineAt,
		completedAt,
		retryAt,
	} = row;
	const last = {
		provider,
		accountScope,
		attemptId,
		state,
		startedAt,
		deadlineAt,
		completedAt,
		retryAt,
	};
	return {
		...row,
		...begin(binding, now),
		updatedAt: now,
		recipientHash,
		history:
			row.state.type === "claimed" ? row.history : [...row.history, last],
		version: row.version + 1,
	};
}

export function providerId(state: State) {
	if (state.type === "delivery") return state.delivery.providerMessageId;
	if (state.type === "accepted" || state.type === "unknown")
		return state.providerMessageId;
	return undefined;
}

export function pending(state: State) {
	if (state.type === "delivery")
		return (
			state.delivery.status === "sent" || state.delivery.status === "accepted"
		);
	return (
		state.type === "accepted" ||
		state.type === "unknown" ||
		state.type === "sending"
	);
}

function transition(state: State, change: Change): State | null {
	const known = providerId(state);
	if (state.type === "claimed") return null;
	if (change.type === "result") {
		const incoming = providerId(change.result);
		if (known && incoming && incoming !== known) return null;
		if (state.type === "sending") return change.result;
		if (state.type === "unknown") {
			if (known && !incoming) return state;
			return change.result;
		}
		return state.type === "delivery" || state.type === "accepted"
			? state
			: null;
	}
	if (known && known !== change.delivery.providerMessageId) return null;
	if (state.type === "rejected" || state.type === "not_sent") return null;
	if (
		state.type === "delivery" &&
		!pending(state) &&
		change.delivery.optedOut &&
		!state.delivery.optedOut
	) {
		return {
			type: "delivery",
			delivery: {
				...state.delivery,
				failureCode: change.delivery.failureCode,
				optedOut: true,
			},
		};
	}
	if (!pending(state)) return state;
	if (
		state.type === "delivery" &&
		(state.delivery.status === change.delivery.status ||
			change.delivery.status === "accepted")
	)
		return state;
	return change;
}

export async function reload(storage: SmsStorage, id: string) {
	const record = await storage.read(id);
	if (!record) throw new Error("The SMS record is unavailable.");
	return record;
}

export async function merge(
	storage: SmsStorage,
	initial: StoredSms,
	change: Change,
) {
	let row = initial;
	for (;;) {
		if (row.attemptId !== initial.attemptId) return null;
		const state = transition(row.state, change);
		if (!state) return null;
		if (state === row.state) return row;
		const now = Date.now();
		const next = {
			...row,
			state,
			updatedAt: now,
			completedAt: row.completedAt ?? now,
			retryAt: change.type === "result" ? change.retryAt : undefined,
			version: row.version + 1,
		};
		if (
			row.recipientHash &&
			((state.type === "rejected" && state.reason === "opted_out") ||
				(state.type === "delivery" && state.delivery.optedOut))
		) {
			await storage.setSuppressed(row.recipientHash, true);
		}
		if (await storage.compareAndSet(row.version, next)) return next;
		const fresh = await reload(storage, row.id);
		if (fresh.version <= row.version)
			throw new Error("Cannot reload the concurrent SMS update.");
		row = fresh;
	}
}

export function submission(row: StoredSms, retryAt = row.retryAt) {
	const { id, provider, state } = row;
	if (state.type === "delivery")
		return {
			id,
			provider,
			type: "accepted" as const,
			providerMessageId: state.delivery.providerMessageId,
		};
	if (state.type === "sending" || state.type === "claimed")
		return { id, provider, type: "unknown" as const };
	if (
		state.type === "not_sent" &&
		retryAt !== undefined &&
		Number.isFinite(retryAt)
	)
		return {
			id,
			provider,
			...state,
			retryAfterMs: Math.max(1, retryAt - Date.now()),
		};
	return { id, provider, ...state };
}

export function receipt(row: StoredSms) {
	const { id, provider, state } = row;
	if (state.type === "delivery") {
		const { status, failureCode } = state.delivery;
		return { id, provider, status, ...(failureCode && { failureCode }) };
	}
	if (state.type === "rejected" || state.type === "not_sent")
		return {
			id,
			provider,
			status: state.type,
			reason: state.reason,
			...(row.retryAt !== undefined && { retryAt: row.retryAt }),
		};
	return {
		id,
		provider,
		status: state.type === "sending" ? ("unknown" as const) : state.type,
	};
}
