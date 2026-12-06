import { ProviderUnavailableError } from "@senly/errors";
import { flushRuntimeLogs, initRuntimeLogger } from "@senly/logger";
import { subscribeToLogs } from "@senly/logger/stream";
import { ProviderWatchCursorStatus } from "@senly/machines";
import { describe, expect, it, vi } from "vitest";

import type {
	ProviderWatchCursorKey,
	ProviderWatchCursorRecord,
} from "@/core/db/adapters/internal/provider-watch-cursors";
import {
	readWindowStream,
	type WindowStreamReadResult,
	windowStartPosition,
} from "@/core/payments/observe/window-stream";
import type { PulledRecoveryOutcome } from "@/core/payments/pull-sweeper";
import { verifyC2BConfirmation } from "@/core/payments/pull-sweeper";
import {
	DARAJA_PULL_HISTORY_MS,
	DARAJA_PULL_MAX_WINDOW_MS,
	DARAJA_PULL_OVERLAP_MS,
	DARAJA_PULL_STREAM_ID,
	type DarajaAdapter,
} from "@/core/providers/daraja";
import { formatDarajaPullWindowDate } from "@/core/providers/daraja/time";
import type {
	ParsedPullTransaction,
	ParsedPullTransactions,
} from "@/core/providers/daraja/types";
import {
	createTestDarajaAdapter,
	TEST_DARAJA_COLLECT_ONLY_SETTINGS,
	TEST_DARAJA_SETTINGS,
} from "@/test-support/daraja";

const tx = (id: string): ParsedPullTransaction => ({
	transaction_id: id,
	trx_date: "2026-07-05T10:00:00Z",
	transaction_at: 0,
	msisdn: "254700000000",
	transaction_type: "c2b-pay-bill-debit",
	bill_ref_number: "INV-001",
	amount: 1500,
});

const page = (
	ids: string[],
	{ empty = false, rawCount }: { empty?: boolean; rawCount?: number } = {},
): ParsedPullTransactions => ({
	response_code: empty ? "1001" : "1000",
	empty,
	total_returned: rawCount ?? ids.length,
	transactions: ids.map(tx),
});

describe("verifyC2BConfirmation", () => {
	const job = {
		transaction_id: "LIVE1",
		transaction_time: "20260705130000",
		amount: 1500,
		business_short_code: "600000",
		bill_ref_number: "INV-001",
		attempt: 0,
	};
	const nowMs = Date.parse("2026-07-05T10:01:00Z");
	const deps = (pages: ParsedPullTransactions[]) => ({
		nowMs,
		pullPage: vi.fn(
			async (
				_window: { start_date: string; end_date: string },
				_offset: number,
			) => pages.shift() ?? page([], { empty: true }),
		),
		recover: vi.fn(async (): Promise<PulledRecoveryOutcome> => "recovered"),
		reschedule: vi.fn(async () => {}),
		logger: { warn: vi.fn() },
	});

	it("settles from the Pull row with the same TransID, paging a window around TransTime", async () => {
		const d = deps([page(["a", "b"]), page(["LIVE1"])]);

		expect(await verifyC2BConfirmation(job, d)).toBe("recovered");
		expect(d.pullPage.mock.calls).toEqual([
			[
				{ start_date: "2026-07-05 12:50:00", end_date: "2026-07-05 13:01:00" },
				0,
			],
			[
				{ start_date: "2026-07-05 12:50:00", end_date: "2026-07-05 13:01:00" },
				2,
			],
		]);
		expect(d.recover).toHaveBeenCalledOnce();
		expect(d.recover).toHaveBeenCalledWith(tx("LIVE1"));
		expect(d.reschedule).not.toHaveBeenCalled();
	});

	it("reschedules with the next delay while Pull does not list the TransID", async () => {
		const d = deps([page(["other"])]);

		expect(await verifyC2BConfirmation(job, d)).toBe("rescheduled");
		expect(d.recover).not.toHaveBeenCalled();
		expect(d.reschedule).toHaveBeenCalledWith({ ...job, attempt: 1 }, 30_000);
	});

	it("retries a failed Pull on the same schedule", async () => {
		const d = deps([]);
		d.pullPage.mockRejectedValueOnce(new Error("503"));

		expect(await verifyC2BConfirmation({ ...job, attempt: 1 }, d)).toBe(
			"rescheduled",
		);
		expect(d.reschedule).toHaveBeenCalledWith({ ...job, attempt: 2 }, 120_000);
	});

	it("stops after the last retry without settling", async () => {
		const d = deps([]);

		expect(await verifyC2BConfirmation({ ...job, attempt: 3 }, d)).toBe(
			"not_found",
		);
		expect(d.reschedule).not.toHaveBeenCalled();
		expect(d.recover).not.toHaveBeenCalled();
		expect(d.logger.warn).toHaveBeenCalledOnce();
	});

	it.each([
		["amount", { amount: 250_000 }],
		["bill reference", { bill_ref_number: "INV-999" }],
	])(
		"warns and settles from the Pull row when the confirmation's %s disagrees",
		async (_field, claim) => {
			const d = deps([page(["LIVE1"])]);

			expect(await verifyC2BConfirmation({ ...job, ...claim }, d)).toBe(
				"recovered",
			);
			expect(d.logger.warn).toHaveBeenCalledOnce();
			expect(d.recover).toHaveBeenCalledOnce();
			expect(d.recover).toHaveBeenCalledWith(tx("LIVE1"));
			expect(d.reschedule).not.toHaveBeenCalled();
		},
	);
});

describe("Daraja Pull window stream", () => {
	const pullSettings = {
		...TEST_DARAJA_SETTINGS,
		pull: { nominatedNumber: "254700000099", lookbackHours: 2 },
	};

	it("declares the Pull stream with historyMs set to 172_800_000 only when Pull is configured", () => {
		const withoutPull = createTestDarajaAdapter(
			undefined,
			TEST_DARAJA_COLLECT_ONLY_SETTINGS,
		);
		expect(withoutPull.observe).toBeUndefined();

		const withPull = createTestDarajaAdapter(undefined, pullSettings);
		expect(withPull.observe?.streams()).toEqual([
			{
				id: DARAJA_PULL_STREAM_ID,
				network: "mpesa",
				activeEveryMs: 600_000,
				idleEveryMs: 600_000,
				historyMs: 172_800_000,
			},
		]);
		expect(DARAJA_PULL_HISTORY_MS).toBe(172_800_000);
	});

	it("pages through Daraja Pull rows and converts them into final TransferFacts", async () => {
		const offsets: number[] = [];
		const adapter = createTestDarajaAdapter(
			{
				pullTransactions: async (request) => {
					offsets.push(request.offset ?? 0);
					if ((request.offset ?? 0) === 0) {
						return {
							ResponseCode: "1000",
							Response: [
								[
									{
										transactionId: "TX1",
										trxDate: "2026-11-20T11:55:00Z",
										msisdn: "254700000001",
										transactiontype: "c2b-pay-bill-debit",
										billreference: "INV-001",
										amount: "15.00",
									},
								],
							],
						};
					}
					return { ResponseCode: "1001", Response: "[[]]" };
				},
			},
			pullSettings,
		);
		const now = new Date("2026-11-20T12:00:00.000Z");
		const after = {
			order: BigInt(Date.parse("2026-11-20T11:50:00.000Z")),
			token: "2026-11-20 14:50:00",
		};
		const head = await adapter.observe!.head(
			DARAJA_PULL_STREAM_ID,
			now,
			new AbortController().signal,
		);
		const scanned = await adapter.observe!.scan(
			{
				stream: DARAJA_PULL_STREAM_ID,
				after,
				upTo: head.position,
				now,
				pending: [],
			},
			new AbortController().signal,
		);

		expect(offsets).toEqual([0, 1]);
		expect(scanned.next).toEqual(head.position);
		expect(scanned.facts).toEqual([
			expect.objectContaining({
				kind: "transfer",
				transaction: "TX1",
				receipt: "TX1",
				from: "254700000001",
				to: pullSettings.collect.businessShortCode,
				amount: 1500n,
				matchKeys: ["INV-001"],
				trust: "final",
			}),
		]);
	});

	it("throws ProviderUnavailableError on an error response code so the cursor never advances past an unread window", async () => {
		const adapter = createTestDarajaAdapter(
			{
				pullTransactions: async () => ({
					ResponseCode: "500.003.1001",
					Response: "[[]]",
				}),
			},
			pullSettings,
		);
		const now = new Date("2026-11-20T12:00:00.000Z");
		await expect(
			adapter.observe!.scan(
				{
					stream: DARAJA_PULL_STREAM_ID,
					after: { order: BigInt(now.getTime() - 60_000), token: "" },
					upTo: { order: BigInt(now.getTime()), token: "" },
					now,
					pending: [],
				},
				new AbortController().signal,
			),
		).rejects.toBeInstanceOf(ProviderUnavailableError);
	});

	const busyPullAdapter = (
		pages: number,
		offsets: number[],
		transactionAt: (offset: number) => string = (offset) => `TX${offset}`,
	) =>
		createTestDarajaAdapter(
			{
				pullTransactions: async (request) => {
					const offset = request.offset ?? 0;
					offsets.push(offset);
					if (offset >= pages) {
						return { ResponseCode: "1001", Response: "[[]]" };
					}
					return {
						ResponseCode: "1000",
						Response: [
							[
								{
									transactionId: transactionAt(offset),
									trxDate: "2026-11-20T11:55:00Z",
									msisdn: "254700000001",
									transactiontype: "c2b-pay-bill-debit",
									billreference: "INV-001",
									amount: "15.00",
								},
							],
						],
					};
				},
			},
			pullSettings,
		);

	const pullWarnings = async (run: () => Promise<void>) => {
		await initRuntimeLogger("pull-sweeper-test", { silent: true });
		const warnings: { action: unknown; details: unknown }[] = [];
		const unsubscribe = subscribeToLogs(
			(event) =>
				void warnings.push({ action: event.action, details: event.details }),
			{ filter: (event) => String(event.action).startsWith("daraja.pull.") },
		);
		try {
			await run();
			await flushRuntimeLogs();
		} finally {
			unsubscribe();
		}
		return warnings;
	};

	interface InMemoryPullState {
		cursor: ProviderWatchCursorRecord;
		storedTimes: Map<string, number>;
	}

	const inMemoryPullReads = (adapter: DarajaAdapter, now: Date) => {
		const signal = new AbortController().signal;
		const key = {
			provider: adapter.id,
			network: "mpesa",
			account: pullSettings.collect.businessShortCode,
			stream: DARAJA_PULL_STREAM_ID,
		};
		const state: InMemoryPullState = {
			cursor: {
				id: "cur_1",
				...key,
				status: ProviderWatchCursorStatus.ACTIVE,
				position: { order: BigInt(now.getTime() - 10 * 60_000), token: "" },
				created_at: now,
				updated_at: now,
			},
			storedTimes: new Map(),
		};
		const read = () =>
			readWindowStream({
				provider: adapter.id,
				stream: adapter.observe!.streams()[0]!,
				account: key.account,
				now,
				head: async (stream, asOf) => ({
					ok: true,
					attempts: 1,
					value: await adapter.observe!.head(stream, asOf, signal),
				}),
				scan: async (scanInput) => ({
					ok: true,
					attempts: 1,
					value: await adapter.observe!.scan(scanInput, signal),
				}),
				storeFacts: async (facts) => {
					for (const fact of facts) {
						if (fact.kind !== "transfer") continue;
						state.storedTimes.set(
							fact.transaction,
							(state.storedTimes.get(fact.transaction) ?? 0) + 1,
						);
					}
					return {
						transactions: facts.length,
						recovered: facts.length,
						duplicates: 0,
						unmatched: 0,
						errors: 0,
					};
				},
				cursors: {
					findProviderWatchCursor: async () => state.cursor,
					advanceProviderWatchCursor: async (_key, position) => {
						state.cursor = { ...state.cursor, position };
						return state.cursor;
					},
					failProviderWatchCursor: async () => {
						state.cursor = {
							...state.cursor,
							status: ProviderWatchCursorStatus.FAILING,
						};
						return state.cursor;
					},
				},
			});
		return { state, read };
	};

	it("reads a window of more than 20 pages across scans, resuming at the next Pull offset and reading each page once", async () => {
		const offsets: number[] = [];
		const adapter = busyPullAdapter(45, offsets);
		const signal = new AbortController().signal;
		const now = new Date("2026-11-20T12:00:00.000Z");
		const startMs = now.getTime() - 10 * 60_000;
		const queryStartMs = startMs - DARAJA_PULL_OVERLAP_MS;
		const { position: upTo } = await adapter.observe!.head(
			DARAJA_PULL_STREAM_ID,
			now,
			signal,
		);
		let after = { order: BigInt(startMs), token: "" };
		const transactions: string[] = [];
		const nexts: { order: bigint; token: string }[] = [];
		for (let scan = 0; scan < 3; scan += 1) {
			const scanned = await adapter.observe!.scan(
				{ stream: DARAJA_PULL_STREAM_ID, after, upTo, now, pending: [] },
				signal,
			);
			for (const fact of scanned.facts) {
				if (fact.kind === "transfer") transactions.push(fact.transaction);
			}
			nexts.push(scanned.next);
			after = scanned.next;
		}

		expect(offsets).toEqual(Array.from({ length: 46 }, (_, i) => i));
		expect(transactions).toEqual(
			Array.from({ length: 45 }, (_, i) => `TX${i}`),
		);
		expect(nexts).toEqual([
			{
				order: BigInt(startMs),
				token: `pull-resume:${queryStartMs}:${now.getTime()}:20:20`,
			},
			{
				order: BigInt(startMs),
				token: `pull-resume:${queryStartMs}:${now.getTime()}:40:40`,
			},
			upTo,
		]);
	});

	it("warns and starts the window over at offset 0 when the stored resume point has left the 48-hour Pull lookback", async () => {
		const offsets: number[] = [];
		const adapter = busyPullAdapter(0, offsets);
		const now = new Date("2026-11-20T12:00:00.000Z");
		const startMs = now.getTime() - DARAJA_PULL_HISTORY_MS + 60_000;
		const staleStartMs = startMs - DARAJA_PULL_OVERLAP_MS;
		const staleEndMs = startMs + DARAJA_PULL_MAX_WINDOW_MS;
		const warnings = await pullWarnings(async () => {
			await adapter.observe!.scan(
				{
					stream: DARAJA_PULL_STREAM_ID,
					after: {
						order: BigInt(startMs),
						token: `pull-resume:${staleStartMs}:${staleEndMs}:20:20`,
					},
					upTo: { order: BigInt(now.getTime()), token: "" },
					now,
					pending: [],
				},
				new AbortController().signal,
			);
		});

		expect(offsets).toEqual([0]);
		expect(warnings).toEqual([
			{
				action: "daraja.pull.resume_dropped",
				details: {
					start_date: formatDarajaPullWindowDate(staleStartMs),
					end_date: formatDarajaPullWindowDate(staleEndMs),
					offset: 20,
					pages: 20,
				},
			},
		]);
	});

	it("carries on past one read's chunk budget in the next read, storing every page once", async () => {
		const pages = 1_300;
		const offsets: number[] = [];
		const now = new Date("2026-11-20T12:00:00.000Z");
		const { state, read } = inMemoryPullReads(
			busyPullAdapter(pages, offsets),
			now,
		);

		expect((await read()).status).toBe("advanced");
		expect(state.cursor.position.token).toMatch(
			/^pull-resume:\d+:\d+:1280:1280$/,
		);
		expect((await read()).status).toBe("advanced");
		expect(state.cursor.position).toEqual({
			order: BigInt(now.getTime()),
			token: formatDarajaPullWindowDate(now.getTime()),
		});

		expect(offsets).toEqual(Array.from({ length: pages + 1 }, (_, i) => i));
		expect(state.storedTimes.size).toBe(pages);
		expect([...state.storedTimes.values()].every((times) => times === 1)).toBe(
			true,
		);
	});

	it("fails the cursor as truncated with a warning once a window that never ends reaches 2,000 pages, then stops calling Pull", async () => {
		const offsets: number[] = [];
		const now = new Date("2026-11-20T12:00:00.000Z");
		const { state, read } = inMemoryPullReads(
			busyPullAdapter(Number.POSITIVE_INFINITY, offsets),
			now,
		);
		const results: WindowStreamReadResult[] = [];
		const warnings = await pullWarnings(async () => {
			for (let attempt = 0; attempt < 3; attempt += 1) {
				results.push(await read());
			}
		});

		expect(results.map((result) => result.status)).toEqual([
			"advanced",
			"failed",
			"failed",
		]);
		expect(results[2]).toMatchObject({
			stage: "scan",
			failure: { kind: "truncated" },
		});
		expect(state.cursor.status).toBe(ProviderWatchCursorStatus.FAILING);
		expect(state.cursor.position.token).toMatch(
			/^pull-resume:\d+:\d+:2000:2000$/,
		);
		expect(offsets).toEqual(Array.from({ length: 2_000 }, (_, i) => i));
		expect(state.storedTimes.size).toBe(2_000);
		expect(warnings.map((warning) => warning.action)).toEqual([
			"daraja.pull.page_ceiling",
			"daraja.pull.page_ceiling",
		]);
	});

	it("fails the cursor as truncated with a warning when Pull returns the same page for the next offset", async () => {
		const offsets: number[] = [];
		const now = new Date("2026-11-20T12:00:00.000Z");
		const { state, read } = inMemoryPullReads(
			busyPullAdapter(Number.POSITIVE_INFINITY, offsets, () => "TXSAME"),
			now,
		);
		let result: WindowStreamReadResult | undefined;
		const warnings = await pullWarnings(async () => {
			result = await read();
		});

		expect(result).toMatchObject({
			status: "failed",
			stage: "scan",
			failure: { kind: "truncated" },
		});
		expect(state.cursor.status).toBe(ProviderWatchCursorStatus.FAILING);
		expect(state.cursor.position.token).toBe("");
		expect(offsets).toEqual([0, 1]);
		expect([...state.storedTimes]).toEqual([["TXSAME", 1]]);
		expect(warnings).toEqual([
			{
				action: "daraja.pull.page_repeated",
				details: expect.objectContaining({ offset: 1, pages: 2 }),
			},
		]);
	});
});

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
