import { ProviderWatchCursorStatus } from "@senly/machines";
import { describe, expect, it, vi } from "vitest";

import type {
	ProviderWatchCursorKey,
	ProviderWatchCursorRecord,
} from "@/core/db/adapters/internal/provider-watch-cursors";
import {
	readWindowStream,
	windowStartPosition,
} from "@/core/payments/observe/window-stream";
describe("windowStartPosition and readWindowStream", () => {
	const nowMs = Date.UTC(2026, 10, 20, 12, 0, 0);
	const historyMs = 172_800_000;
	const stream = {
		id: "pull",
		network: "mpesa",
		activeEveryMs: 600_000,
		idleEveryMs: 600_000,
		historyMs,
	};
	const cursorAt = (
		order: bigint,
		status: ProviderWatchCursorStatus = ProviderWatchCursorStatus.ACTIVE,
	): ProviderWatchCursorRecord => ({
		id: "cur_1",
		provider: "DARAJA",
		network: "mpesa",
		account: "600000",
		stream: "pull",
		status,
		position: { order, token: "tok" },
		created_at: new Date(nowMs - 10_000),
		updated_at: new Date(nowMs - 10_000),
	});

	it("starts 48 hours back with no cursor, resumes from stored cursor, and clamps older cursors to 48 hours", () => {
		expect(windowStartPosition(null, nowMs, historyMs)).toEqual({
			order: BigInt(nowMs - historyMs),
			token: "",
		});
		const recent = cursorAt(BigInt(nowMs - 600_000));
		expect(windowStartPosition(recent, nowMs, historyMs)).toEqual(
			recent.position,
		);
		const stale = cursorAt(BigInt(nowMs - historyMs - 1));
		expect(windowStartPosition(stale, nowMs, historyMs)).toEqual({
			order: BigInt(nowMs - historyMs),
			token: "",
		});
	});

	it("advances the cursor strictly after storeFacts completes and skips paused cursors", async () => {
		const order: string[] = [];
		const stored = cursorAt(BigInt(nowMs - 600_000));
		const cursors = {
			findProviderWatchCursor: vi.fn(
				async (_key: ProviderWatchCursorKey) => stored,
			),
			advanceProviderWatchCursor: vi.fn(async (_key, pos) => {
				order.push("advance");
				return { ...stored, position: pos };
			}),
			failProviderWatchCursor: vi.fn(async () => ({
				...stored,
				status: ProviderWatchCursorStatus.FAILING,
			})),
		};

		const result = await readWindowStream({
			provider: "DARAJA",
			stream,
			account: "600000",
			now: new Date(nowMs),
			head: async () => ({
				ok: true,
				attempts: 1,
				value: {
					position: { order: BigInt(nowMs), token: "end" },
					headTime: new Date(nowMs),
					latestTime: new Date(nowMs),
				},
			}),
			scan: async (scanInput) => ({
				ok: true,
				attempts: 1,
				value: {
					facts: [],
					dropped: [],
					next: scanInput.upTo,
					nextTime: new Date(nowMs),
				},
			}),
			storeFacts: async () => {
				order.push("store");
				return {
					transactions: 0,
					recovered: 0,
					duplicates: 0,
					unmatched: 0,
					errors: 0,
				};
			},
			cursors,
		});

		expect(result.status).toBe("advanced");
		expect(order).toEqual(["store", "advance"]);

		cursors.findProviderWatchCursor.mockResolvedValueOnce(
			cursorAt(BigInt(nowMs - 600_000), ProviderWatchCursorStatus.PAUSED),
		);
		const headSpy = vi.fn();
		const paused = await readWindowStream({
			provider: "DARAJA",
			stream,
			account: "600000",
			now: new Date(nowMs),
			head: headSpy,
			scan: vi.fn(),
			storeFacts: vi.fn(),
			cursors,
		});
		expect(paused.status).toBe("paused");
		expect(headSpy).not.toHaveBeenCalled();
	});

	it("passes the pending receipts to the scan and hands its dropped receipts to onDropped", async () => {
		const stored = cursorAt(BigInt(nowMs - 600_000));
		const seenPending: string[][] = [];
		const dropped: string[][] = [];
		const result = await readWindowStream({
			provider: "STABLECOIN",
			stream,
			account: "0xreceiver",
			now: new Date(nowMs),
			head: async () => ({
				ok: true,
				attempts: 1,
				value: {
					position: { order: BigInt(nowMs), token: "end" },
					headTime: new Date(nowMs),
					latestTime: new Date(nowMs),
				},
			}),
			pending: async () => [{ receipt: "0xkept:0" }, { receipt: "0xgone:0" }],
			scan: async (scanInput) => {
				const receipts = scanInput.pending.map(({ receipt }) => receipt);
				seenPending.push(receipts);
				return {
					ok: true,
					attempts: 1,
					value: {
						facts: [],
						dropped: receipts.filter((receipt) => receipt === "0xgone:0"),
						next: scanInput.upTo,
						nextTime: new Date(nowMs),
					},
				};
			},
			storeFacts: async () => ({
				transactions: 0,
				recovered: 0,
				duplicates: 0,
				unmatched: 0,
				errors: 0,
			}),
			onDropped: async (receipts) => {
				dropped.push([...receipts]);
			},
			cursors: {
				findProviderWatchCursor: async () => stored,
				advanceProviderWatchCursor: async (_key, position) => ({
					...stored,
					position,
				}),
				failProviderWatchCursor: async () => stored,
			},
		});

		expect(result.status).toBe("advanced");
		expect(seenPending).toEqual([["0xkept:0", "0xgone:0"]]);
		expect(dropped).toEqual([["0xgone:0"]]);
	});

	it("marks cursor FAILING without advancing when storeFacts reports per-fact errors", async () => {
		const stored = cursorAt(BigInt(nowMs - 600_000));
		const cursors = {
			findProviderWatchCursor: vi.fn(async () => stored),
			advanceProviderWatchCursor: vi.fn(),
			failProviderWatchCursor: vi.fn(async () => ({
				...stored,
				status: ProviderWatchCursorStatus.FAILING,
			})),
		};

		const result = await readWindowStream({
			provider: "DARAJA",
			stream,
			account: "600000",
			now: new Date(nowMs),
			head: async () => ({
				ok: true,
				attempts: 1,
				value: {
					position: { order: BigInt(nowMs), token: "end" },
					headTime: new Date(nowMs),
					latestTime: new Date(nowMs),
				},
			}),
			scan: async (scanInput) => ({
				ok: true,
				attempts: 1,
				value: {
					facts: [],
					dropped: [],
					next: scanInput.upTo,
					nextTime: new Date(nowMs),
				},
			}),
			storeFacts: async () => ({
				transactions: 1,
				recovered: 0,
				duplicates: 0,
				unmatched: 0,
				errors: 1,
			}),
			cursors,
		});

		expect(result.status).toBe("failed");
		expect(cursors.failProviderWatchCursor).toHaveBeenCalledOnce();
		expect(cursors.advanceProviderWatchCursor).not.toHaveBeenCalled();
	});

	it("marks cursor FAILING without advancing when scan hits page bound without progress", async () => {
		const stored = cursorAt(
			BigInt(nowMs - 600_000),
			ProviderWatchCursorStatus.FAILING,
		);
		const cursors = {
			findProviderWatchCursor: vi.fn(async () => stored),
			advanceProviderWatchCursor: vi.fn(),
			failProviderWatchCursor: vi.fn(async () => stored),
		};
		const warn = vi.fn();

		const result = await readWindowStream({
			provider: "DARAJA",
			stream,
			account: "600000",
			now: new Date(nowMs),
			head: async () => ({
				ok: true,
				attempts: 1,
				value: {
					position: { order: BigInt(nowMs), token: "end" },
					headTime: new Date(nowMs),
					latestTime: new Date(nowMs),
				},
			}),
			scan: async (scanInput) => ({
				ok: true,
				attempts: 1,
				value: {
					facts: [],
					dropped: [],
					next: scanInput.after,
					nextTime: new Date(Number(scanInput.after.order)),
				},
			}),
			storeFacts: async () => ({
				transactions: 0,
				recovered: 0,
				duplicates: 0,
				unmatched: 0,
				errors: 0,
			}),
			cursors,
			logger: { warn },
		});

		expect(result.status).toBe("failed");
		if (result.status === "failed") {
			expect(result.failure).toEqual({ kind: "truncated" });
		}
		expect(cursors.advanceProviderWatchCursor).not.toHaveBeenCalled();
		expect(cursors.failProviderWatchCursor).toHaveBeenCalledOnce();
		expect(warn).toHaveBeenCalledOnce();
	});
});
