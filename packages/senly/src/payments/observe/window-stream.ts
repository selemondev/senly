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

export const readWindowStream = async (
	input: ReadWindowStreamInput,
): Promise<WindowStreamReadResult> => {
	const { stream } = input;
	if (stream.historyMs === null || stream.historyMs <= 0) {
		throw new SenlyError(
			`Observe stream ${input.provider}/${stream.id} is not a window stream (historyMs must be positive).`,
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

	const after = windowStartPosition(
		cursor,
		input.now.getTime(),
		stream.historyMs,
	);
	const headOutcome = await input.head(stream.id, input.now);
	if (!headOutcome.ok) {
		const failed = await input.cursors.failProviderWatchCursor(key, after);
		return {
			status: "failed",
			stage: "head",
			failure: headOutcome.failure,
			cursor: failed,
		};
	}

	const upTo = headOutcome.value.position;
	if (upTo.order < after.order) {
		return { status: "skipped", reason: "cursor_ahead_of_head", cursor };
	}

	const scanOutcome = await input.scan({
		stream: stream.id,
		after,
		upTo,
		now: input.now,
		pending: [],
	});
	if (!scanOutcome.ok) {
		const failed = await input.cursors.failProviderWatchCursor(key, after);
		return {
			status: "failed",
			stage: "scan",
			failure: scanOutcome.failure,
			cursor: failed,
		};
	}

	const { facts, next } = scanOutcome.value;
	if (next.order < after.order) {
		const failed = await input.cursors.failProviderWatchCursor(key, after);
		return {
			status: "failed",
			stage: "scan",
			failure: { kind: "defect", errorClass: "BackwardsStreamPosition" },
			cursor: failed,
		};
	}

	let summary: WindowStreamStoreResult;
	try {
		summary = await input.storeFacts(facts);
	} catch (error) {
		try {
			await input.cursors.failProviderWatchCursor(key, after);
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

	if (summary.errors > 0) {
		const failed = await input.cursors.failProviderWatchCursor(key, after);
		return {
			status: "failed",
			stage: "store",
			failure: { kind: "store_errors", errors: summary.errors },
			cursor: failed,
			summary,
		};
	}

	const advanced = await input.cursors.advanceProviderWatchCursor(key, next);
	return {
		status: "advanced",
		after,
		next,
		cursor: advanced,
		summary,
	};
};
