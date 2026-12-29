import { currencyExponent } from "@senly/shared";

import type { CallbackSource } from "../callbacks/dispatch";
import type { FinalTransfer, PaymentMethod } from "../contract";
import { isText } from "../validation";
import type { Registration } from "./binding";
import { acceptsAmount, readTransfer } from "./operations";

interface Schedule {
	readonly network: string;
	readonly historyMs: number;
	readonly windowMs: number;
	readonly overlapMs: number;
	readonly intervalMs: number;
}

export interface ReconciliationWindow {
	readonly from: Date;
	readonly to: Date;
}

export interface ReconciliationPort extends Schedule {
	scan(
		window: ReconciliationWindow,
		signal: AbortSignal,
	): Promise<readonly FinalTransfer[]>;
}

export type ReconciliationSource = CallbackSource & Schedule;

function matchesChannel(
	[key, method]: [string, PaymentMethod],
	transfer: FinalTransfer,
) {
	const { currency, decimals, baseUnits } = transfer.value;
	return (
		(method.network ?? key) === transfer.network &&
		method.currencies.includes(currency) &&
		(method.asset ?? currency) === transfer.asset &&
		(method.decimals === undefined || method.decimals === decimals) &&
		decimals === currencyExponent(currency) &&
		Number.isSafeInteger(Number(baseUnits))
	);
}

function readProofs(
	facts: readonly FinalTransfer[],
	source: ReconciliationSource,
	methods: readonly [string, PaymentMethod][],
	from: number,
	to: number,
): readonly FinalTransfer[] {
	if (!Array.isArray(facts))
		throw new TypeError("Expected a list of reconciled transfers.");
	const receipts = new Set<string>();
	const transactions = new Set<string>();
	const proofs: FinalTransfer[] = [];
	for (const fact of facts) {
		if (fact.type !== "transfer") throw new TypeError("Expected a transfer.");
		const transfer = readTransfer(fact);
		const { transactionId, receipt, reference, occurredAt } = transfer;
		if (
			transfer.trust !== "final" ||
			transfer.origin != null ||
			transfer.account !== source.account ||
			transfer.network !== source.network ||
			!reference ||
			reference.trim() !== reference ||
			occurredAt.getTime() < from ||
			occurredAt.getTime() > to ||
			receipts.has(receipt) ||
			transactions.has(transactionId)
		)
			throw new TypeError("Invalid or duplicate reconciled transfer.");
		const proof: FinalTransfer = { ...transfer, trust: "final" };
		if (!methods.some((method) => matchesChannel(method, proof)))
			throw new TypeError("Reconciled transfer does not match a channel.");
		receipts.add(receipt);
		transactions.add(transactionId);
		proofs.push(proof);
	}
	return proofs;
}

export function createReconciliation(
	entries: ReadonlyMap<string, Registration>,
	registrationFor: (source: CallbackSource) => Registration | undefined,
	ensureOpen: () => void,
) {
	const sources = new Map<string, ReconciliationSource>();
	for (const { provider, source, active } of entries.values()) {
		if (!active || !provider.reconciliation) continue;
		const { network, historyMs, windowMs, overlapMs, intervalMs, scan } =
			provider.reconciliation;
		if (
			!(scan instanceof Function) ||
			!isText(network) ||
			!Object.entries(provider.methods).some(
				([key, method]) => (method.network ?? key) === network,
			) ||
			![historyMs, windowMs, intervalMs].every(
				(ms) => Number.isSafeInteger(ms) && ms > 0,
			) ||
			!Number.isSafeInteger(overlapMs) ||
			overlapMs < 0 ||
			overlapMs >= windowMs ||
			windowMs > historyMs
		)
			throw new TypeError("Invalid reconciliation schedule or network.");
		sources.set(
			source.registration,
			Object.freeze({
				...source,
				network,
				historyMs,
				windowMs,
				overlapMs,
				intervalMs,
			}),
		);
	}

	return {
		reconciliationSources: Object.freeze([...sources.values()]),
		canApply(source: CallbackSource, proof: FinalTransfer): boolean {
			const entry = registrationFor(source);
			if (
				!entry ||
				proof.type !== "transfer" ||
				proof.trust !== "final" ||
				proof.origin != null ||
				proof.account !== entry.source.account ||
				!isText(proof.reference)
			)
				return false;
			const { currency, baseUnits } = proof.value;
			return Object.entries(entry.provider.methods).some(
				(channel) =>
					matchesChannel(channel, proof) &&
					acceptsAmount(channel[1], { currency, amount: Number(baseUnits) }),
			);
		},
		async reconcile(
			source: ReconciliationSource,
			window: ReconciliationWindow,
			signal: AbortSignal,
		): Promise<readonly FinalTransfer[]> {
			signal.throwIfAborted();
			const entry = registrationFor(source);
			const expected = entry && sources.get(entry.source.registration);
			const provider = entry?.provider;
			if (
				!provider?.reconciliation ||
				!expected ||
				source.network !== expected.network ||
				source.historyMs !== expected.historyMs ||
				source.windowMs !== expected.windowMs ||
				source.overlapMs !== expected.overlapMs ||
				source.intervalMs !== expected.intervalMs
			)
				throw new TypeError("Unknown reconciliation source.");
			if (!(window.from instanceof Date) || !(window.to instanceof Date))
				throw new TypeError("Invalid reconciliation window.");
			const from = window.from.getTime();
			const to = window.to.getTime();
			if (
				!Number.isFinite(from) ||
				!Number.isFinite(to) ||
				from >= to ||
				to - from > expected.windowMs
			)
				throw new RangeError("Invalid reconciliation window.");
			const facts = await provider.reconciliation.scan(
				{ from: new Date(from), to: new Date(to) },
				signal,
			);
			signal.throwIfAborted();
			ensureOpen();
			return readProofs(
				facts,
				expected,
				Object.entries(provider.methods),
				from,
				to,
			);
		},
	};
}
