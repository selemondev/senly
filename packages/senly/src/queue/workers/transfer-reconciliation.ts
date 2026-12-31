import { ProviderWatchCursorStatus } from "@senly/machines";

import { currentClock, realClock } from "@/core/context/clock";
import {
	reconciliationId,
	recordReconciledTransfer,
} from "@/core/payments/inbound/configured";
import { verifyIncomingTransfer } from "@/core/payments/inbound/verify-transfer";
import { windowStartPosition } from "@/core/payments/observe/window-stream";
import { checkProviderState } from "@/core/providers/configured";
import type { PaymentContext } from "@/core/types/context";

const MAX_WINDOWS = 16;

export async function reconcileTransfers(
	ctx: PaymentContext,
	id: string,
	signal: AbortSignal,
) {
	const registry = ctx.paymentRegistry.configured;
	const source = registry?.observations.reconciliationSources.find(
		(candidate) => reconciliationId(candidate) === id,
	);
	if (
		!registry ||
		!source ||
		source.testClock !== null ||
		currentClock().testClockId ||
		ctx.serving?.status === "intake"
	)
		return { status: "inactive" } as const;
	signal.throwIfAborted();
	const key = {
		provider: source.registration,
		network: source.network,
		account: source.account,
		stream: id,
	};
	const store = ctx.internalAdapter;
	const cursor = await store.findProviderWatchCursor(key);
	if (cursor?.status === ProviderWatchCursorStatus.PAUSED)
		return { status: "paused" } as const;
	const end = Math.floor(realClock.now().getTime() / 1000) * 1000;
	let position = windowStartPosition(cursor, end, source.historyMs);
	if (position.order >= BigInt(end)) return { status: "current" } as const;
	let from = Math.max(
		end - source.historyMs,
		Number(position.order) - source.overlapMs,
	);
	let scanned = 0;
	let credited = 0;
	let failure: { error: unknown } | undefined;
	for (let i = 0; i < MAX_WINDOWS && from < end; i++) {
		const to = Math.min(end, from + source.windowMs);
		signal.throwIfAborted();
		await checkProviderState(ctx);
		try {
			const proofs = await registry.observations.reconcile(
				source,
				{ from: new Date(from), to: new Date(to) },
				signal,
			);
			for (const proof of proofs.toSorted(
				(a, b) =>
					a.occurredAt.getTime() - b.occurredAt.getTime() ||
					a.receipt.localeCompare(b.receipt),
			)) {
				signal.throwIfAborted();
				try {
					const receipt = await recordReconciledTransfer(ctx, source, proof);
					scanned++;
					if (
						receipt?.review_reason === "unverified" &&
						(await verifyIncomingTransfer(ctx, receipt, signal))
					)
						credited++;
				} catch (error) {
					failure ??= { error };
				}
			}
			signal.throwIfAborted();
			if (!failure) {
				const updated = await store.advanceProviderWatchCursor(key, {
					order: BigInt(to),
					token: "",
				});
				if (updated.status === ProviderWatchCursorStatus.PAUSED)
					return { status: "paused" } as const;
				position = updated.position;
			}
		} catch (error) {
			signal.throwIfAborted();
			failure ??= { error };
		}
		from = to;
	}
	if (failure) {
		const latest = await store.findProviderWatchCursor(key);
		if (latest && latest.position.order > position.order)
			return { status: "superseded" } as const;
		await store.failProviderWatchCursor(key, position);
		throw failure.error;
	}
	return { status: "advanced", scanned, credited } as const;
}
