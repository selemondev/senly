import { SenlyError } from "@senly/errors";
import { ProviderWatchCursorStatus } from "@senly/machines";

import type {
	ProviderCallFailure,
	ReadOutcome,
} from "@/core/circuit-breaker/provider-call-policy";
import type {
	ProviderWatchCursorKey,
	ProviderWatchCursorMethods,
	ProviderWatchCursorRecord,
} from "@/core/db/adapters/internal/provider-watch-cursors";
import type {
	ObserveStream,
	ProviderFact,
	ScanInput,
	ScanResult,
	StreamHead,
	StreamPosition,
} from "@/core/payments/contract";
import type { PaymentContext } from "@/core/types/context";

export interface WindowStreamStoreResult {
	transactions: number;
	recovered: number;
	duplicates: number;
	unmatched: number;
	errors: number;
}

export type WindowStreamReadFailure =
	| ProviderCallFailure
	| { kind: "breaker_open" }
	| { kind: "truncated" }
	| { kind: "store_errors"; errors: number };

export type WindowStreamReadResult =
	| {
			status: "advanced";
			after: StreamPosition;
			next: StreamPosition;
			cursor: ProviderWatchCursorRecord;
			summary: WindowStreamStoreResult;
	  }
	| {
			status: "paused";
			cursor: ProviderWatchCursorRecord;
	  }
	| {
			status: "skipped";
			reason: "cursor_ahead_of_head";
			cursor: ProviderWatchCursorRecord | null;
	  }
	| {
			status: "failed";
			stage: "head" | "scan" | "store";
			failure: WindowStreamReadFailure;
			cursor: ProviderWatchCursorRecord;
			summary?: WindowStreamStoreResult;
	  };

export interface ReadWindowStreamInput {
	provider: string;
	stream: ObserveStream;
	account: string;
	now: Date;
	head: (stream: string, now: Date) => Promise<ReadOutcome<StreamHead>>;
	scan: (input: ScanInput) => Promise<ReadOutcome<ScanResult>>;
	storeFacts: (
		facts: readonly ProviderFact[],
	) => Promise<WindowStreamStoreResult>;
	pending?: () => Promise<ScanInput["pending"]>;
	onDropped?: (dropped: readonly string[]) => Promise<void>;
	cursors: Pick<
		ProviderWatchCursorMethods,
		| "findProviderWatchCursor"
		| "advanceProviderWatchCursor"
		| "failProviderWatchCursor"
	>;
	logger?: Pick<PaymentContext["logger"], "warn">;
}

export const windowStartPosition = (
	cursor: ProviderWatchCursorRecord | null,
	nowMs: number,
	historyMs: number,
): StreamPosition => {
	const earliestMs = BigInt(Math.trunc(nowMs) - historyMs);
	if (cursor === null || cursor.position.order < earliestMs) {
		return { order: earliestMs, token: "" };
	}
	return cursor.position;
};

const MAX_CHUNKS_PER_READ = 64;

const mergeSummary = (
	total: WindowStreamStoreResult,
	chunk: WindowStreamStoreResult,
): void => {
	total.transactions += chunk.transactions;
	total.recovered += chunk.recovered;
	total.duplicates += chunk.duplicates;
	total.unmatched += chunk.unmatched;
	total.errors += chunk.errors;
};

export const readWindowStream = async (
	input: ReadWindowStreamInput,
): Promise<WindowStreamReadResult> => {
	const { stream } = input;
	if (stream.historyMs !== null && stream.historyMs <= 0) {
		throw new SenlyError(
			`Observe stream ${input.provider}/${stream.id} has a non-positive historyMs.`,
		);
	}
	const key: ProviderWatchCursorKey = {
		provider: input.provider,
		network: stream.network,
		account: input.account,
		stream: stream.id,
	};
	const cursor = await input.cursors.findProviderWatchCursor(key);
	if (cursor?.status === ProviderWatchCursorStatus.PAUSED) {
		return { status: "paused", cursor };
	}

	const headOutcome = await input.head(stream.id, input.now);
	if (!headOutcome.ok) {
		const fallbackAfter =
			stream.historyMs !== null
				? windowStartPosition(cursor, input.now.getTime(), stream.historyMs)
				: (cursor?.position ?? { order: 0n, token: "0" });
		const failed = await input.cursors.failProviderWatchCursor(
			key,
			fallbackAfter,
		);
		return {
			status: "failed",
			stage: "head",
			failure: headOutcome.failure,
			cursor: failed,
		};
	}

	const upTo = headOutcome.value.position;
	const after =
		stream.historyMs !== null
			? windowStartPosition(cursor, input.now.getTime(), stream.historyMs)
			: (cursor?.position ?? upTo);
	if (upTo.order < after.order) {
		return { status: "skipped", reason: "cursor_ahead_of_head", cursor };
	}

	const summary: WindowStreamStoreResult = {
		transactions: 0,
		recovered: 0,
		duplicates: 0,
		unmatched: 0,
		errors: 0,
	};
	let current = after;
	let latestCursor: ProviderWatchCursorRecord | null = null;

	for (let chunk = 0; chunk < MAX_CHUNKS_PER_READ; chunk += 1) {
		const scanOutcome = await input.scan({
			stream: stream.id,
			after: current,
			upTo,
			now: input.now,
			pending: input.pending ? await input.pending() : [],
		});
		if (!scanOutcome.ok) {
			const failed = await input.cursors.failProviderWatchCursor(key, current);
			const result: Extract<WindowStreamReadResult, { status: "failed" }> = {
				status: "failed",
				stage: "scan",
				failure: scanOutcome.failure,
				cursor: failed,
			};
			if (chunk > 0) result.summary = summary;
			return result;
		}

		const { facts, dropped, next } = scanOutcome.value;
		if (next.order < current.order) {
			const failed = await input.cursors.failProviderWatchCursor(key, current);
			const result: Extract<WindowStreamReadResult, { status: "failed" }> = {
				status: "failed",
				stage: "scan",
				failure: { kind: "defect", errorClass: "BackwardsStreamPosition" },
				cursor: failed,
			};
			if (chunk > 0) result.summary = summary;
			return result;
		}

		let chunkSummary: WindowStreamStoreResult;
		try {
			chunkSummary = await input.storeFacts(facts);
		} catch (error) {
			try {
				await input.cursors.failProviderWatchCursor(key, current);
			} catch (cursorError) {
				input.logger?.warn("Window stream failed to mark cursor failing", {
					provider: { provider: input.provider },
					details: { stream: stream.id },
					error: {
						name: cursorError instanceof Error ? cursorError.name : "Error",
						message:
							cursorError instanceof Error
								? cursorError.message
								: String(cursorError),
					},
				});
			}
			throw error;
		}
		mergeSummary(summary, chunkSummary);

		if (dropped.length > 0 && input.onDropped) {
			await input.onDropped(dropped);
		}

		if (chunkSummary.errors > 0) {
			const failed = await input.cursors.failProviderWatchCursor(key, current);
			return {
				status: "failed",
				stage: "store",
				failure: { kind: "store_errors", errors: summary.errors },
				cursor: failed,
				summary,
			};
		}

		if (
			current.order < upTo.order &&
			next.order === current.order &&
			next.token === current.token
		) {
			input.logger?.warn(
				"Window stream scan reached its page bound without advancing cursor",
				{
					provider: { provider: input.provider },
					details: {
						stream: stream.id,
						afterOrder: current.order.toString(),
						upToOrder: upTo.order.toString(),
					},
				},
			);
			const failed = await input.cursors.failProviderWatchCursor(key, current);
			return {
				status: "failed",
				stage: "scan",
				failure: { kind: "truncated" },
				cursor: failed,
				summary,
			};
		}

		latestCursor = await input.cursors.advanceProviderWatchCursor(key, next);
		current = next;
		if (latestCursor.status === ProviderWatchCursorStatus.PAUSED) {
			return { status: "paused", cursor: latestCursor };
		}
		if (current.order >= upTo.order) {
			break;
		}
	}

	return {
		status: "advanced",
		after,
		next: current,
		cursor: latestCursor!,
		summary,
	};
};
