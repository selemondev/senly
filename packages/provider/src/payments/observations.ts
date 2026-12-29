import type { CallbackSource } from "../callbacks/dispatch";
import type {
	FinalTransfer,
	ObservePort,
	PaymentMethod,
	TransferFact,
} from "../contract";
import type { ResolvedProviderError } from "../errors";
import { isText } from "../validation";
import type { Registration } from "./binding";
import { refused, selection } from "./binding";
import { readTransfer } from "./operations";
import { createReconciliation } from "./reconciliation";

export interface Stream extends CallbackSource {
	readonly id: string;
	readonly method: string;
}

export interface ScanInput {
	readonly stream: Stream;
	readonly cursor: string | null;
	readonly upTo?: string;
	readonly pending?: readonly string[];
}

export type Lookup =
	| { status: "pending" | "final"; transfers: readonly TransferFact[] }
	| { status: "not_found" }
	| { status: "failed"; error: ResolvedProviderError };

interface Watcher {
	readonly stream: Stream;
	readonly method: PaymentMethod;
	readonly entry: Registration;
	readonly observe: ObservePort;
}

function receiptIds(ids: readonly string[] = []) {
	if (!Array.isArray(ids))
		throw new TypeError("Expected a list of receipt identifiers.");
	const unique = new Set<string>();
	for (const id of ids) {
		if (!isText(id) || unique.has(id))
			throw new TypeError("Expected unique receipt identifiers.");
		unique.add(id);
	}
	return unique;
}

function readTransfers(
	{ stream, method }: Watcher,
	facts: readonly TransferFact[],
) {
	if (!Array.isArray(facts))
		throw new TypeError("Expected a list of transfers.");
	const transfers: TransferFact[] = [];
	const seen = new Set<string>();
	for (const fact of facts) {
		if (fact.type !== "transfer") throw new TypeError("Expected a transfer.");
		const transfer = readTransfer(fact);
		if (
			transfer.account !== stream.account ||
			(method.network !== undefined && method.network !== transfer.network) ||
			(method.asset !== undefined && method.asset !== transfer.asset) ||
			(method.decimals !== undefined &&
				method.decimals !== transfer.value.decimals) ||
			!method.currencies.includes(transfer.value.currency)
		)
			throw new TypeError("Transfer does not match the observation stream.");
		const key = JSON.stringify([
			transfer.network,
			transfer.transactionId,
			transfer.receipt,
		]);
		if (seen.has(key)) throw new TypeError("Duplicate transfer receipt.");
		seen.add(key);
		transfers.push(transfer);
	}
	return transfers;
}

export function createObservations(
	entries: ReadonlyMap<string, Registration>,
	ensureOpen: () => void,
) {
	const watchers = new Map<string, Watcher>();
	for (const entry of entries.values()) {
		const { observe, methods } = entry.provider;
		for (const [key, method] of Object.entries(methods)) {
			if (method.flow !== "PAYER_TRANSFER") continue;
			if (!observe) throw new TypeError("Missing transfer observer.");
			const stream = Object.freeze({
				...entry.source,
				method: key,
				id: selection(entry, [key]),
			});
			watchers.set(stream.id, { stream, method, entry, observe });
		}
	}
	const streams = Object.freeze(
		Array.from(watchers.values(), (item) => item.stream),
	);

	function registrationFor(source: CallbackSource) {
		ensureOpen();
		const entry = entries.get(source.registration);
		if (
			!entry ||
			source.account !== entry.source.account ||
			source.providerId !== entry.source.providerId ||
			source.mode !== entry.source.mode ||
			source.merchant !== entry.source.merchant ||
			source.testClock !== entry.source.testClock
		)
			return;
		return entry;
	}

	function resolve(stream: Stream, signal: AbortSignal) {
		ensureOpen();
		signal.throwIfAborted();
		const watcher = watchers.get(stream.id);
		if (
			!watcher ||
			stream.method !== watcher.stream.method ||
			stream.registration !== watcher.stream.registration ||
			stream.providerId !== watcher.stream.providerId ||
			stream.account !== watcher.stream.account ||
			stream.mode !== watcher.stream.mode ||
			stream.merchant !== watcher.stream.merchant ||
			stream.testClock !== watcher.stream.testClock
		)
			throw new TypeError("Unknown observation stream.");
		return watcher;
	}

	return Object.freeze({
		...createReconciliation(entries, registrationFor, ensureOpen),
		canVerify(source: CallbackSource) {
			return !!registrationFor(source)?.provider.verifyTransfer;
		},
		async verify(
			source: CallbackSource,
			fact: TransferFact,
			signal: AbortSignal,
		): Promise<FinalTransfer | null> {
			signal.throwIfAborted();
			const verify = registrationFor(source)?.provider.verifyTransfer;
			if (
				!verify ||
				fact.account !== source.account ||
				fact.type !== "transfer"
			)
				return null;
			const expected = readTransfer(structuredClone(fact));
			const result = await verify(structuredClone(expected), signal);
			signal.throwIfAborted();
			ensureOpen();
			if (!result || result.type !== "transfer") return null;
			const proof = readTransfer(result);
			if (
				proof.trust !== "final" ||
				proof.account !== expected.account ||
				proof.receipt !== expected.receipt ||
				proof.transactionId !== expected.transactionId ||
				proof.network !== expected.network ||
				proof.asset !== expected.asset ||
				proof.reference !== expected.reference ||
				proof.occurredAt.getTime() !== expected.occurredAt.getTime() ||
				proof.value.currency !== expected.value.currency ||
				proof.value.decimals !== expected.value.decimals ||
				proof.value.baseUnits !== expected.value.baseUnits
			)
				return null;
			return { ...proof, trust: "final" };
		},
		streams() {
			ensureOpen();
			return streams;
		},
		async head(stream: Stream, signal: AbortSignal) {
			const watcher = resolve(stream, signal);
			if (!watcher.observe.head)
				throw new Error("This provider does not support stream heads.");
			const { cursor, latestTime } = await watcher.observe.head(
				watcher.stream.method,
				signal,
			);
			signal.throwIfAborted();
			if (
				!isText(cursor) ||
				(latestTime !== null &&
					(!(latestTime instanceof Date) ||
						!Number.isFinite(latestTime.getTime())))
			)
				throw new TypeError("Invalid stream head.");
			return {
				cursor,
				latestTime: latestTime === null ? null : new Date(latestTime),
			};
		},
		async scan(
			{ stream, cursor, upTo, pending }: ScanInput,
			signal: AbortSignal,
		) {
			const watcher = resolve(stream, signal);
			if (
				(cursor !== null && !isText(cursor)) ||
				(upTo !== undefined && !isText(upTo))
			)
				throw new TypeError("Invalid scan cursor.");
			const requested = receiptIds(pending);
			const page = await watcher.observe.scan(
				{
					method: watcher.stream.method,
					cursor,
					upTo,
					pending: Object.freeze([...requested]),
				},
				signal,
			);
			signal.throwIfAborted();
			const next = page.cursor;
			if (!isText(next)) throw new TypeError("Invalid scan cursor.");
			const transfers = readTransfers(watcher, page.transfers);
			const dropped = receiptIds(page.dropped);
			for (const receipt of dropped) {
				if (!requested.has(receipt))
					throw new TypeError("Dropped receipt was not pending.");
			}
			if (transfers.some((transfer) => dropped.has(transfer.receipt)))
				throw new TypeError("A dropped receipt cannot have a transfer.");
			return { cursor: next, transfers, dropped: [...dropped] };
		},
		async lookup(
			{ stream, transactionId }: { stream: Stream; transactionId: string },
			signal: AbortSignal,
		): Promise<Lookup> {
			const watcher = resolve(stream, signal);
			if (!watcher.observe.lookup)
				throw new Error("This provider does not support transaction lookup.");
			if (!isText(transactionId))
				throw new TypeError("Missing transaction ID.");
			const result = await watcher.observe.lookup(
				{ method: watcher.stream.method, transactionId },
				signal,
			);
			signal.throwIfAborted();
			const { status } = result;
			switch (status) {
				case "not_found":
					return { status };
				case "failed": {
					const { providerCode } = result;
					if (!isText(providerCode))
						throw new TypeError("Missing provider error code.");
					return {
						status,
						error: refused(watcher.entry, "collect", providerCode).error,
					};
				}
				case "pending":
				case "final": {
					const transfers = readTransfers(watcher, result.transfers);
					const trust = status === "final" ? "final" : "seen";
					if (
						transfers.some(
							(item) =>
								item.transactionId !== transactionId || item.trust !== trust,
						)
					)
						throw new TypeError(
							"Transfer does not match the transaction or its finality.",
						);
					return { status, transfers };
				}
				default:
					throw new TypeError("Invalid transaction lookup result.");
			}
		},
	});
}

export type Observations = ReturnType<typeof createObservations>;
