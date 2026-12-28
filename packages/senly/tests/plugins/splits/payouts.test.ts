import { ApiError } from "@senly/errors";
import { Currency, DEFAULT_CURRENCY } from "@senly/shared";
import { describe, expect, it, vi } from "vitest";
import * as z from "zod";

import { fixedClock, runWithClock } from "@/core/context/clock";
import { computeSplitBalance } from "@/core/plugins/splits/math";
import {
	buildSplitCallbackUrls,
	dispatchSplitPayoutJob,
	initiateSplitPayout,
	reconcileSplitPayout,
	reconcileSplitPayoutStatusJob,
	resolveSplitPayout,
	retrySplitPayout,
	runAutomaticPayoutRetryJob,
	settleSplitPayoutCallback,
	SPLIT_JOB_DISPATCH_PAYOUT,
	SPLIT_JOB_RECONCILE_PAYOUT,
	SPLIT_JOB_RETRY_AUTOMATIC_PAYOUT,
	sweepStuckSplitPayouts,
} from "@/core/plugins/splits/payouts";
import {
	appendLedgerEntry,
	createRecipient,
	createSplitPayoutRow,
	findAllLedgerEntriesByRecipient,
	findSplitPayoutById,
	setRecipientStatus,
} from "@/core/plugins/splits/store";
import {
	resolveSplitPayoutTransport,
	SPLIT_MOBILE_MONEY_RESULT_PATH,
	SPLIT_MOBILE_MONEY_TIMEOUT_PATH,
	type ClassifiedSendFailure,
	type ParsedSplitPayoutCallback,
	type ParsedSplitPayoutTimeout,
	type QuerySplitPayoutStatusInput,
	type SendSplitPayoutAck,
	type SendSplitPayoutInput,
	type SplitPayoutBalance,
	type SplitPayoutTransport,
} from "@/core/plugins/splits/transport";
import {
	type ResolvedSplitsOptions,
	resolveSplitsOptions,
} from "@/core/plugins/splits/types";
import type {
	SenlyPluginContext,
	SenlyPluginEventData,
	SenlyPluginEventEmitOptions,
} from "@/core/plugins/types";
import type { EventResponse } from "@/core/schemas";
import type { DBAdapter, Where } from "@/core/types/db/adapter";
import type { RedisClient } from "@/core/types/redis";
import type { JsonValue } from "@/core/utils/metadata";
import { createDarajaRegistry, darajaFixtureEnv } from "@/test-support/daraja";
import { partialFake } from "@/test-support/partial-fake";

type TestCell = JsonValue | Date | undefined;
type TestRow = Record<string, TestCell>;

interface UniqueConstraintDef {
	name: string;
	field: string;
}

const uniqueConstraintsFor = (
	model: string,
): readonly UniqueConstraintDef[] => {
	switch (model) {
		case "split_recipients":
			return [
				{ name: "split_recipients_external_id_unique", field: "external_id" },
			];
		case "split_ledger_entries":
			return [
				{
					name: "split_ledger_entries_idempotency_key_unique",
					field: "idempotency_key",
				},
			];
		case "split_payouts":
			return [
				{
					name: "split_payouts_idempotency_key_unique",
					field: "idempotency_key",
				},
				{
					name: "split_payouts_provider_originator_conversation_id_unique",
					field: "provider_originator_conversation_id",
				},
				{
					name: "split_payouts_provider_conversation_id_unique",
					field: "provider_conversation_id",
				},
			];
		default:
			return [];
	}
};

const stringSchema = z.string();
const numberOrBooleanSchema = z.union([z.number(), z.boolean()]);

const comparableValue = (
	value: TestCell | Where["value"],
): number | string | boolean | null => {
	if (value === null || value === undefined) return null;
	if (value instanceof Date) return value.getTime();
	const str = stringSchema.safeParse(value);
	if (str.success) {
		if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/.test(str.data)) {
			const parsed = Date.parse(str.data);
			if (!Number.isNaN(parsed)) return parsed;
		}
		return str.data;
	}
	const primitive = numberOrBooleanSchema.safeParse(value);
	if (primitive.success) return primitive.data;
	return String(value);
};

const matchCondition = (row: TestRow, condition: Where): boolean => {
	const raw = row[condition.field] ?? null;
	const operator = condition.operator ?? "eq";
	const target = condition.value;

	if (operator === "eq") {
		if (target === null) return raw === null;
		return comparableValue(raw) === comparableValue(target);
	}
	if (operator === "ne") {
		if (target === null) return raw !== null;
		return comparableValue(raw) !== comparableValue(target);
	}
	if (operator === "in") {
		if (!Array.isArray(target)) return false;
		const left = comparableValue(raw);
		return target.some((item) => comparableValue(item) === left);
	}
	if (operator === "not_in") {
		if (!Array.isArray(target)) return true;
		const left = comparableValue(raw);
		return !target.some((item) => comparableValue(item) === left);
	}
	const left = comparableValue(raw);
	const right = comparableValue(target);
	if (left === null || right === null) return false;
	if (operator === "lt") return left < right;
	if (operator === "lte") return left <= right;
	if (operator === "gt") return left > right;
	if (operator === "gte") return left >= right;
	return false;
};

const matchesWhere = (row: TestRow, where?: Where[]): boolean => {
	if (!where || where.length === 0) return true;
	const andGroup = where.filter((w) => w.connector !== "OR");
	const orGroup = where.filter((w) => w.connector === "OR");
	const andMatch = andGroup.every((w) => matchCondition(row, w));
	const orMatch =
		orGroup.length === 0 || orGroup.some((w) => matchCondition(row, w));
	return andMatch && orMatch;
};

const testRowSchema = z.record(
	z.string(),
	z.custom<TestCell>(() => true),
);

interface RecordedEvent {
	name: string;
	data: SenlyPluginEventData;
	options?: SenlyPluginEventEmitOptions;
}

interface RecordedJob {
	name: string;
	payload: unknown;
	options?: { delay?: number; jobId?: string };
}

interface MockTransportController {
	transport: SplitPayoutTransport;
	sentPayouts: SendSplitPayoutInput[];
	queriedStatuses: QuerySplitPayoutStatusInput[];
	recordedFunds: SplitPayoutBalance[];
	setShortfall: (shortfall: SplitPayoutBalance | null) => void;
	setSendImpl: (
		impl: (input: SendSplitPayoutInput) => Promise<SendSplitPayoutAck>,
	) => void;
	setQueryImpl: (
		impl: (input: QuerySplitPayoutStatusInput) => Promise<void>,
	) => void;
	setClassifyImpl: (impl: (cause: unknown) => ClassifiedSendFailure) => void;
	setRecordFundsImpl: (
		impl: (funds: SplitPayoutBalance) => Promise<void>,
	) => void;
	setTokenSecret: (secret: string | null) => void;
}

const createMockTransport = (options?: {
	tokenSecret?: string | null;
	enableStatusQuery?: boolean;
}): MockTransportController => {
	let shortfall: SplitPayoutBalance | null = null;
	let tokenSecret: string | null = options?.tokenSecret ?? null;
	const sentPayouts: SendSplitPayoutInput[] = [];
	const queriedStatuses: QuerySplitPayoutStatusInput[] = [];
	const recordedFunds: SplitPayoutBalance[] = [];

	let sendImpl = async (
		input: SendSplitPayoutInput,
	): Promise<SendSplitPayoutAck> => ({
		originatorConversationId: input.originatorConversationId,
		conversationId: `AG_CONV_${sentPayouts.length}`,
	});

	let classifyImpl = (cause: unknown): ClassifiedSendFailure => {
		if (cause instanceof ApiError && cause.statusCode < 500) {
			return {
				outcome: "rejected",
				failureCode: cause.errorCode,
				retryable: false,
			};
		}
		return {
			outcome: "unknown",
			failureCode: "DARAJA_TEMP_FAILURE",
			retryable: false,
		};
	};

	let queryImpl = async (
		_input: QuerySplitPayoutStatusInput,
	): Promise<void> => {};

	let recordFundsImpl = async (funds: SplitPayoutBalance): Promise<void> => {
		recordedFunds.push(funds);
	};

	const signToken = (splitPayoutId: string, at: Date): string | null => {
		if (!tokenSecret) return null;
		const expiresAt = Math.floor(at.getTime() / 1000) + 24 * 60 * 60;
		return `${splitPayoutId}.${expiresAt}.sig_${tokenSecret}`;
	};

	const verifyToken = (
		token: string | null | undefined,
		at: Date,
	): string | null => {
		if (!tokenSecret || !token) return null;
		const parts = token.split(".");
		if (parts.length !== 3) return null;
		const [payoutId, expiresRaw, sig] = parts;
		if (!payoutId || !expiresRaw || sig !== `sig_${tokenSecret}`) return null;
		const expiresAt = Number(expiresRaw);
		if (!Number.isFinite(expiresAt)) return null;
		return expiresAt > Math.floor(at.getTime() / 1000) ? payoutId : null;
	};

	const moneySchema = z.object({
		amount: z.int(),
		currency: z.enum([Currency.KES, Currency.USD]),
	});
	const callback = z.object({
		originatorConversationId: z.string(),
		conversationId: z.string(),
		providerCode: z.string(),
		providerMessage: z.string(),
		fundingBalance: z
			.object({ available: moneySchema, recordedAt: z.int() })
			.optional(),
		isStatusQueryResult: z.boolean().optional(),
	});
	const resultBodySchema = z.discriminatedUnion("success", [
		callback.extend({
			success: z.literal(true),
			transactionId: z.string().min(1),
			completedAt: z.int(),
			payment: moneySchema.extend({ recipient: z.string() }),
			retryable: z.literal(false).default(false),
		}),
		callback.extend({
			success: z.literal(false),
			transactionId: z.string().nullable(),
			retryable: z.boolean().default(false),
		}),
	]);

	const timeoutBodySchema = z.object({
		originatorConversationId: z.string().nullable().default(null),
		conversationId: z.string().nullable().default(null),
		providerCode: z.string().default("B2C_QUEUE_TIMEOUT"),
		providerMessage: z.string().default("Queue timeout"),
	});

	const transport: SplitPayoutTransport = {
		callTimeoutMs: 5_000,
		resultCallbackPath: SPLIT_MOBILE_MONEY_RESULT_PATH,
		timeoutCallbackPath: SPLIT_MOBILE_MONEY_TIMEOUT_PATH,
		findBalanceShortfall: async () => shortfall,
		sendPayout: async (input) => {
			sentPayouts.push(input);
			return sendImpl(input);
		},
		classifySendFailure: (cause) => classifyImpl(cause),
		parseResultCallback: (body): ParsedSplitPayoutCallback =>
			resultBodySchema.parse(body),
		parseTimeoutCallback: (body): ParsedSplitPayoutTimeout =>
			timeoutBodySchema.parse(body),
		recordAccountFunds: async (funds) => recordFundsImpl(funds),
		signCallbackToken: (splitPayoutId, at) => signToken(splitPayoutId, at),
		verifyCallbackToken: (token, at) => verifyToken(token, at),
		hasCallbackTokenSecret: () => Boolean(tokenSecret),
		isAllowedCallbackIp: (ip) => ip === "196.201.214.200",
	};

	if (options?.enableStatusQuery) {
		transport.queryPayoutStatus = async (
			input: QuerySplitPayoutStatusInput,
		) => {
			queriedStatuses.push(input);
			await queryImpl(input);
		};
	}

	return {
		transport,
		sentPayouts,
		queriedStatuses,
		recordedFunds,
		setShortfall: (next) => {
			shortfall = next;
		},
		setSendImpl: (next) => {
			sendImpl = next;
		},
		setQueryImpl: (next) => {
			queryImpl = next;
		},
		setClassifyImpl: (next) => {
			classifyImpl = next;
		},
		setRecordFundsImpl: (next) => {
			recordFundsImpl = next;
		},
		setTokenSecret: (next) => {
			tokenSecret = next;
		},
	};
};

const createInMemoryRedis = (): RedisClient => {
	const store = new Map<string, string>();
	return partialFake<RedisClient>({
		get: async <T>(key: string): Promise<T | null> => {
			const raw = store.get(key);
			if (raw === undefined) return null;
			// SAFETY: in-memory Redis test double stores JSON-serialized values matching the caller's generic type.
			return JSON.parse(raw) as T;
		},
		set: async <T>(key: string, value: T): Promise<void> => {
			store.set(key, JSON.stringify(value));
		},
		del: async (key: string): Promise<void> => {
			store.delete(key);
		},
	});
};

const createHarness = (options?: {
	initialNow?: Date;
	yieldOnFindMany?: boolean;
}) => {
	const tables = new Map<string, TestRow[]>();
	let currentNow = options?.initialNow ?? new Date("2026-12-10T10:00:00.000Z");
	const emittedEvents: RecordedEvent[] = [];
	const enqueuedJobs: RecordedJob[] = [];
	const redis = createInMemoryRedis();

	const rowLockQueues = new Map<string, Promise<void>>();
	let activeLockReleaseStack: Array<Array<() => void>> = [];

	const acquireRowLock = async (
		key: string,
		txReleases: Array<() => void>,
	): Promise<void> => {
		for (;;) {
			const tail = rowLockQueues.get(key);
			if (!tail) {
				let release!: () => void;
				const next = new Promise<void>((resolve) => {
					release = () => {
						if (rowLockQueues.get(key) === next) {
							rowLockQueues.delete(key);
						}
						resolve();
					};
				});
				rowLockQueues.set(key, next);
				txReleases.push(release);
				return;
			}
			await tail;
		}
	};

	const tableOf = (model: string): TestRow[] => {
		let rows = tables.get(model);
		if (!rows) {
			rows = [];
			tables.set(model, rows);
		}
		return rows;
	};

	const checkUnique = (
		model: string,
		candidate: TestRow,
		skipRow?: TestRow,
	): void => {
		const constraints = uniqueConstraintsFor(model);
		const rows = tableOf(model);
		for (const constraint of constraints) {
			const val = candidate[constraint.field];
			if (val === null || val === undefined) continue;
			const collides = rows.some(
				(existing) =>
					existing !== skipRow && existing[constraint.field] === val,
			);
			if (collides) {
				const error = Object.assign(
					new Error(
						`duplicate key value violates unique constraint "${constraint.name}"`,
					),
					{ code: "23505", constraint: constraint.name },
				);
				throw error;
			}
		}
	};

	const createScopedAdapter = (
		txReleases: Array<() => void> | null,
		heldKeys: Set<string>,
	): DBAdapter => {
		const scoped = partialFake<DBAdapter>({
			id: "in-memory-splits-payouts-test",
			now: async () => new Date(currentNow.getTime()),
			create: async ({ model, data }) => {
				const row = { ...testRowSchema.parse(data) };
				checkUnique(model, row);
				tableOf(model).push(row);
				// SAFETY: in-memory test adapter returns the stored row for the caller's plugin model.
				return { ...row } as never;
			},
			findOne: async ({ model, where }) => {
				const found = tableOf(model).find((row) => matchesWhere(row, where));
				// SAFETY: in-memory test adapter returns the stored row or null for the caller's plugin model.
				return (found ? { ...found } : null) as never;
			},
			findMany: async ({ model, where, limit, offset, sortBy, lock }) => {
				if (lock === "update" && txReleases) {
					const idCondition = where?.find((w) => w.field === "id");
					const lockKey = `${model}:${String(idCondition?.value ?? "*")}`;
					if (!heldKeys.has(lockKey)) {
						await acquireRowLock(lockKey, txReleases);
						heldKeys.add(lockKey);
					}
				}
				if (options?.yieldOnFindMany) {
					await new Promise((resolve) => setTimeout(resolve, 10));
				}
				const matched: TestRow[] = [];
				for (const row of tableOf(model)) {
					if (matchesWhere(row, where)) {
						matched.push({ ...row });
					}
				}
				let rows = matched;
				if (sortBy) {
					const dir = sortBy.direction === "desc" ? -1 : 1;
					rows.sort((a, b) => {
						const av = comparableValue(a[sortBy.field]);
						const bv = comparableValue(b[sortBy.field]);
						if (av !== bv) {
							if (av === null) return -1 * dir;
							if (bv === null) return 1 * dir;
							return av < bv ? -1 * dir : 1 * dir;
						}
						const aid = comparableValue(a.id);
						const bid = comparableValue(b.id);
						if (aid === bid) return 0;
						if (aid === null) return -1 * dir;
						if (bid === null) return 1 * dir;
						return aid < bid ? -1 * dir : 1 * dir;
					});
				}
				if (offset !== undefined) rows = rows.slice(offset);
				if (limit !== undefined) rows = rows.slice(0, limit);
				// SAFETY: in-memory test adapter returns stored rows for the caller's plugin model.
				return rows as never;
			},
			update: async ({ model, where, update }) => {
				const rows = tableOf(model);
				const existing = rows.find((row) => matchesWhere(row, where));
				if (!existing) {
					// SAFETY: in-memory test adapter returns null when no row matches update.
					return null as never;
				}
				const next = { ...existing, ...testRowSchema.parse(update) };
				checkUnique(model, next, existing);
				Object.assign(existing, next);
				// SAFETY: in-memory test adapter returns the updated row for the caller's plugin model.
				return { ...existing } as never;
			},
			savepoint: async (fn) => fn(),
		});

		scoped.transaction = async (cb) => {
			if (txReleases) {
				return cb(scoped);
			}
			const releases: Array<() => void> = [];
			const keys = new Set<string>();
			activeLockReleaseStack.push(releases);
			const txAdapter = createScopedAdapter(releases, keys);
			try {
				return await cb(txAdapter);
			} finally {
				activeLockReleaseStack = activeLockReleaseStack.filter(
					(entry) => entry !== releases,
				);
				for (const release of releases.reverse()) {
					release();
				}
			}
		};

		return scoped;
	};

	const adapter = createScopedAdapter(null, new Set());
	const logger = {
		set: vi.fn(),
		debug: vi.fn(),
		info: vi.fn(),
		warn: vi.fn(),
		error: vi.fn(),
	};

	const ctx = partialFake<SenlyPluginContext>({
		pluginId: "splits",
		namespace: "splits",
		baseURL: "https://api.example.com/api/senly",
		options: partialFake<SenlyPluginContext["options"]>({
			redis,
		}),
		adapter,
		logger,
		events: {
			emit: async (name, data, emitOptions) => {
				emittedEvents.push({ name, data, options: emitOptions });
				return partialFake<EventResponse>({
					id: `evt_${emittedEvents.length}`,
					type: name,
				});
			},
		},
		jobs: {
			enqueue: async (name, payload, jobOptions) => {
				enqueuedJobs.push({
					name,
					payload,
					options: jobOptions
						? { delay: jobOptions.delay, jobId: jobOptions.jobId }
						: undefined,
				});
				return null;
			},
		},
	});

	const withFixedNow = <T>(fn: () => Promise<T>): Promise<T> =>
		runWithClock(fixedClock("clock_test", currentNow), fn);

	const defaultOptions: ResolvedSplitsOptions = resolveSplitsOptions();

	const creditRecipient = async (
		recipientId: string,
		amount: number,
		key = `alloc:pi_${Math.random().toString(36).slice(2)}:${recipientId}`,
	) => {
		await appendLedgerEntry(adapter, {
			recipientId,
			currency: DEFAULT_CURRENCY,
			kind: "allocation_credit",
			amount,
			idempotencyKey: key,
			createdAt: currentNow,
		});
	};

	return {
		ctx,
		adapter,
		redis,
		logger,
		tables,
		emittedEvents,
		enqueuedJobs,
		defaultOptions,
		withFixedNow,
		creditRecipient,
		setNow: (date: Date) => {
			currentNow = date;
		},
	};
};

const darajaPayouts = async (
	h: ReturnType<typeof createHarness>,
	scenario: "accepted" | "ambiguous" | "oauth" | "wrong-reference" = "accepted",
) => {
	const sent = z.object({
		OriginatorConversationID: z.string(),
		ResultURL: z.string(),
		QueueTimeOutURL: z.string(),
		Amount: z.number(),
		PartyB: z.string(),
	});
	const query = z.object({
		OriginalConversationID: z.string(),
		ResultURL: z.string(),
		QueueTimeOutURL: z.string(),
	});
	const sentRequests: z.infer<typeof sent>[] = [];
	const queriedCalls: z.infer<typeof query>[] = [];
	const spy = vi
		.spyOn(globalThis, "fetch")
		.mockImplementation(async (url, init) => {
			const path = new URL(String(url)).pathname;
			if (path === "/oauth/v1/generate")
				return scenario === "oauth"
					? Response.json({}, { status: 401 })
					: Response.json({ access_token: "test", expires_in: "3599" });
			const body: unknown = JSON.parse(z.string().parse(init?.body));
			const accepted = { ResponseCode: "0", ResponseDescription: "Accepted" };
			if (path === "/mpesa/b2c/v3/paymentrequest") {
				const request = sent.parse(body);
				sentRequests.push(request);
				if (scenario === "ambiguous") throw new Error("socket hang up");
				return Response.json({
					...accepted,
					OriginatorConversationID:
						scenario === "wrong-reference"
							? "wrong"
							: request.OriginatorConversationID,
					ConversationID: "AG_20261210_001",
				});
			}
			if (path === "/mpesa/transactionstatus/v1/query") {
				queriedCalls.push(query.parse(body));
				return Response.json({
					...accepted,
					OriginatorConversationID: "tsq_orig_" + queriedCalls.length,
					ConversationID: "tsq_conv_" + queriedCalls.length,
				});
			}
			throw new Error("Unexpected payment request");
		});
	try {
		const registry = await createDarajaRegistry({
			...darajaFixtureEnv(),
			DARAJA_B2C_INITIATOR_NAME: "test-initiator",
			DARAJA_B2C_SECURITY_CREDENTIAL: "encrypted",
		});
		const splitPayouts = registry.configured!.payoutSources.flatMap((s) =>
			s.splitPayout ? [s.splitPayout] : [],
		);
		const transport = resolveSplitPayoutTransport("mobile_money", {
			...h.ctx,
			splitPayouts,
		});
		return {
			transport,
			sentRequests,
			queriedCalls,
			async close() {
				spy.mockRestore();
				await registry.configured?.shutdown();
			},
		};
	} catch (error) {
		spy.mockRestore();
		throw error;
	}
};

describe("splits payout initiation, B2C dispatch, callback settlement, and retries", () => {
	it("1. reserves whole-shilling step leaving fractional cents in available and enqueues dispatchPayout", async () => {
		const h = createHarness();
		const recipient = await createRecipient(h.adapter, {
			name: "Seller One",
			destination: { type: "mobile_money", phoneNumber: "0712345678" },
			mode: "instant",
		});
		await h.creditRecipient(recipient.id, 10_550);

		const payout = await h.withFixedNow(() =>
			initiateSplitPayout(
				h.ctx,
				{
					recipientId: recipient.id,
					currency: DEFAULT_CURRENCY,
					automatic: true,
				},
				h.defaultOptions,
			),
		);

		expect(payout).not.toBeNull();
		expect(payout?.id.startsWith("sppo_")).toBe(true);
		expect(payout).toMatchObject({
			recipientId: recipient.id,
			currency: DEFAULT_CURRENCY,
			grossAmount: 10_500,
			feeAmount: 0,
			netAmount: 10_500,
			status: "pending",
		});

		const entries = await findAllLedgerEntriesByRecipient(h.adapter, {
			recipientId: recipient.id,
			currency: DEFAULT_CURRENCY,
		});
		const reserveEntry = entries.find((e) => e.kind === "payout_reserved");
		expect(reserveEntry).toMatchObject({
			kind: "payout_reserved",
			amount: -10_500,
			splitPayoutId: payout?.id,
			idempotencyKey: `reserve:${payout?.id}`,
		});

		const balance = computeSplitBalance({
			recipientId: recipient.id,
			currency: DEFAULT_CURRENCY,
			entries,
			payouts: payout ? [payout] : [],
			now: new Date("2026-12-10T10:00:00.000Z"),
		});
		expect(balance).toMatchObject({
			available: 50,
			reserved: 10_500,
			paidTotal: 0,
		});

		expect(h.enqueuedJobs).toHaveLength(1);
		expect(h.enqueuedJobs[0]).toMatchObject({
			name: SPLIT_JOB_DISPATCH_PAYOUT,
			payload: { splitPayoutId: payout?.id, automatic: true },
			options: { jobId: `split-payout-${payout?.id}` },
		});
	});

	it("2. deducts payoutFee once (non-double-deduction) and records amount=0 payout_settled on success", async () => {
		const h = createHarness();
		const mock = createMockTransport();
		const options = resolveSplitsOptions({
			payoutFee: [{ amount: 3_000, currency: DEFAULT_CURRENCY }],
		});
		const recipient = await createRecipient(h.adapter, {
			name: "Fee Seller",
			destination: { type: "mobile_money", phoneNumber: "0712345678" },
			mode: "manual",
		});
		await h.creditRecipient(recipient.id, 100_000);

		const payout = await h.withFixedNow(() =>
			initiateSplitPayout(
				h.ctx,
				{ recipientId: recipient.id, currency: DEFAULT_CURRENCY },
				options,
			),
		);
		expect(payout).toMatchObject({
			grossAmount: 100_000,
			feeAmount: 3_000,
			netAmount: 97_000,
			status: "pending",
		});

		await h.withFixedNow(() =>
			dispatchSplitPayoutJob(h.ctx, { splitPayoutId: payout!.id }, options, {
				transport: mock.transport,
			}),
		);
		expect(mock.sentPayouts[0]?.amount).toBe(97_000);

		const stored = await findSplitPayoutById(h.adapter, payout!.id);
		const settled = await h.withFixedNow(() =>
			settleSplitPayoutCallback(
				h.ctx,
				{
					kind: "result",
					body: {
						originatorConversationId: stored!.providerOriginatorConversationId!,
						conversationId: stored!.providerConversationId!,
						success: true,
						providerCode: "0",
						providerMessage: "Processed successfully",
						transactionId: "UBK123456",
						payment: {
							amount: 97_000,
							currency: Currency.KES,
							recipient: "+254712345678",
						},
						completedAt: Date.parse("2026-12-10T10:05:00.000Z"),
					},
				},
				options,
				{ transport: mock.transport },
			),
		);
		expect(settled).toEqual({ handled: true });

		const entries = await findAllLedgerEntriesByRecipient(h.adapter, {
			recipientId: recipient.id,
			currency: DEFAULT_CURRENCY,
		});
		const settledEntry = entries.find((e) => e.kind === "payout_settled");
		expect(settledEntry).toMatchObject({
			kind: "payout_settled",
			amount: 0,
			splitPayoutId: payout!.id,
			idempotencyKey: `settle:${payout!.id}`,
		});

		const finalPayout = await findSplitPayoutById(h.adapter, payout!.id);
		const balance = computeSplitBalance({
			recipientId: recipient.id,
			currency: DEFAULT_CURRENCY,
			entries,
			payouts: finalPayout ? [finalPayout] : [],
			now: new Date("2026-12-10T10:05:00.000Z"),
		});
		expect(balance).toMatchObject({
			available: 0,
			reserved: 0,
			paidTotal: 97_000,
		});
	});

	it("3. enforces maxAmount, rolling 24-hour dailyLimit, and paused recipient checks", async () => {
		const h = createHarness();
		const options = resolveSplitsOptions({
			maxAmount: [{ amount: 50_000, currency: DEFAULT_CURRENCY }],
			dailyLimit: [{ amount: 80_000, currency: DEFAULT_CURRENCY }],
		});
		const recipient = await createRecipient(h.adapter, {
			name: "Limited Seller",
			destination: { type: "mobile_money", phoneNumber: "0712345678" },
			mode: "manual",
		});
		await h.creditRecipient(recipient.id, 200_000);

		await expect(
			h.withFixedNow(() =>
				initiateSplitPayout(
					h.ctx,
					{
						recipientId: recipient.id,
						currency: DEFAULT_CURRENCY,
						amount: 60_000,
					},
					options,
				),
			),
		).rejects.toMatchObject({ code: "SPLIT_PAYOUT_ABOVE_LIMIT" });

		const first = await h.withFixedNow(() =>
			initiateSplitPayout(
				h.ctx,
				{
					recipientId: recipient.id,
					currency: DEFAULT_CURRENCY,
					amount: 50_000,
				},
				options,
			),
		);
		expect(first?.grossAmount).toBe(50_000);

		await expect(
			h.withFixedNow(() =>
				initiateSplitPayout(
					h.ctx,
					{
						recipientId: recipient.id,
						currency: DEFAULT_CURRENCY,
						amount: 40_000,
					},
					options,
				),
			),
		).rejects.toMatchObject({ code: "SPLIT_DAILY_LIMIT_EXCEEDED" });

		await setRecipientStatus(h.adapter, recipient.id, "paused");
		await expect(
			h.withFixedNow(() =>
				initiateSplitPayout(
					h.ctx,
					{
						recipientId: recipient.id,
						currency: DEFAULT_CURRENCY,
						amount: 10_000,
					},
					options,
				),
			),
		).rejects.toMatchObject({ code: "SPLIT_RECIPIENT_PAUSED" });

		const autoSkipped = await h.withFixedNow(() =>
			initiateSplitPayout(
				h.ctx,
				{
					recipientId: recipient.id,
					currency: DEFAULT_CURRENCY,
					automatic: true,
				},
				options,
			),
		);
		expect(autoSkipped).toBeNull();
	});

	it("4. Review Focus #1: concurrent initiateSplitPayout calls serialize via FOR UPDATE so only one reserves balance", async () => {
		const h = createHarness({ yieldOnFindMany: true });
		const recipient = await createRecipient(h.adapter, {
			name: "Raced Seller",
			destination: { type: "mobile_money", phoneNumber: "0712345678" },
			mode: "manual",
		});
		await h.creditRecipient(recipient.id, 10_000);

		const results = await h.withFixedNow(() =>
			Promise.allSettled([
				initiateSplitPayout(
					h.ctx,
					{
						recipientId: recipient.id,
						currency: DEFAULT_CURRENCY,
						amount: 10_000,
					},
					h.defaultOptions,
				),
				initiateSplitPayout(
					h.ctx,
					{
						recipientId: recipient.id,
						currency: DEFAULT_CURRENCY,
						amount: 10_000,
					},
					h.defaultOptions,
				),
			]),
		);

		const fulfilled = results.filter((r) => r.status === "fulfilled");
		const rejected = results.filter((r) => r.status === "rejected");

		expect(fulfilled).toHaveLength(1);
		expect(rejected).toHaveLength(1);
		expect(
			rejected[0]?.status === "rejected" ? rejected[0].reason : null,
		).toMatchObject({
			code: "SPLIT_INSUFFICIENT_AVAILABLE_BALANCE",
		});

		const entries = await findAllLedgerEntriesByRecipient(h.adapter, {
			recipientId: recipient.id,
			currency: DEFAULT_CURRENCY,
		});
		expect(entries.filter((e) => e.kind === "payout_reserved")).toHaveLength(1);
		expect(h.enqueuedJobs).toHaveLength(1);
	});

	it("ignores foreign balances on a KES dispatch and settlement", async () => {
		const h = createHarness();
		const mock = createMockTransport();
		const fundingBalance = {
			available: { amount: 1, currency: Currency.USD },
			recordedAt: Date.parse("2026-12-10T10:00:00.000Z"),
		};
		mock.setShortfall(fundingBalance);
		const recipient = await createRecipient(h.adapter, {
			name: "Seller",
			destination: { type: "mobile_money", phoneNumber: "0712345678" },
			mode: "manual",
		});
		await h.creditRecipient(recipient.id, 10_000);
		const payout = await h.withFixedNow(() =>
			initiateSplitPayout(
				h.ctx,
				{ recipientId: recipient.id, currency: Currency.KES },
				h.defaultOptions,
			),
		);
		await h.withFixedNow(() =>
			dispatchSplitPayoutJob(
				h.ctx,
				{ splitPayoutId: payout!.id },
				h.defaultOptions,
				{ transport: mock.transport },
			),
		);
		expect(mock.sentPayouts).toHaveLength(1);
		const row = await findSplitPayoutById(h.adapter, payout!.id);
		const body = {
			originatorConversationId: row!.providerOriginatorConversationId!,
			conversationId: row!.providerConversationId!,
			success: true,
			providerCode: "0",
			providerMessage: "OK",
			transactionId: "REF_1",
			completedAt: fundingBalance.recordedAt,
			payment: {
				amount: 10_000,
				currency: Currency.KES,
				recipient: "+254712345678",
			},
			fundingBalance,
		};
		const settle = (currency: Currency) =>
			h.withFixedNow(() =>
				settleSplitPayoutCallback(
					h.ctx,
					{
						kind: "result",
						body: { ...body, payment: { ...body.payment, currency } },
					},
					h.defaultOptions,
					{ transport: mock.transport },
				),
			);
		expect(await settle(Currency.USD)).toEqual({ handled: false });
		expect(await settle(Currency.KES)).toEqual({ handled: true });
		expect(mock.recordedFunds).toEqual([]);
		expect((await findSplitPayoutById(h.adapter, payout!.id))?.status).toBe(
			"succeeded",
		);
	});

	it("5. marks failed, releases reserved balance, emits split.payout.failed, and schedules retry on Daraja B2C float shortfall", async () => {
		const h = createHarness();
		const mock = createMockTransport();
		mock.setShortfall({
			available: { amount: 2_000, currency: Currency.KES },
			recordedAt: Date.parse("2026-12-10T09:59:00.000Z"),
		});
		const recipient = await createRecipient(h.adapter, {
			name: "Auto Seller",
			destination: { type: "mobile_money", phoneNumber: "0712345678" },
			mode: "instant",
		});
		await h.creditRecipient(recipient.id, 15_000);

		const payout = await h.withFixedNow(() =>
			initiateSplitPayout(
				h.ctx,
				{
					recipientId: recipient.id,
					currency: DEFAULT_CURRENCY,
					automatic: true,
				},
				h.defaultOptions,
			),
		);
		h.enqueuedJobs.length = 0;

		await h.withFixedNow(() =>
			dispatchSplitPayoutJob(
				h.ctx,
				{ splitPayoutId: payout!.id, automatic: true },
				h.defaultOptions,
				{ transport: mock.transport, retryDelayMs: 60_000 },
			),
		);

		expect(mock.sentPayouts).toHaveLength(0);

		const failed = await findSplitPayoutById(h.adapter, payout!.id);
		expect(failed).toMatchObject({
			status: "failed",
			retryable: true,
			failureCode: "payout_insufficient_balance",
		});
		expect(failed?.completedAt).not.toBeNull();

		const entries = await findAllLedgerEntriesByRecipient(h.adapter, {
			recipientId: recipient.id,
			currency: DEFAULT_CURRENCY,
		});
		const released = entries.find((e) => e.kind === "payout_released");
		expect(released).toMatchObject({
			kind: "payout_released",
			amount: 15_000,
			splitPayoutId: payout!.id,
			idempotencyKey: `unreserve:${payout!.id}`,
		});

		const balance = computeSplitBalance({
			recipientId: recipient.id,
			currency: DEFAULT_CURRENCY,
			entries,
			payouts: failed ? [failed] : [],
			now: new Date("2026-12-10T10:00:00.000Z"),
		});
		expect(balance.available).toBe(15_000);
		expect(balance.reserved).toBe(0);

		expect(h.emittedEvents).toHaveLength(1);
		expect(h.emittedEvents[0]).toMatchObject({
			name: "split.payout.failed",
			data: {
				retryable: true,
				splitPayout: {
					id: payout!.id,
					status: "failed",
					retryable: true,
				},
			},
		});

		expect(h.enqueuedJobs).toHaveLength(1);
		expect(h.enqueuedJobs[0]).toMatchObject({
			name: SPLIT_JOB_RETRY_AUTOMATIC_PAYOUT,
			payload: { splitPayoutId: payout!.id },
			options: { delay: 60_000, jobId: `split-retry-${payout!.id}` },
		});
	});

	it("6. transitions to processing, signs ResultURL & QueueTimeOutURL with ?t=, and emits split.payout.created on synchronous acceptance", async () => {
		const h = createHarness();
		const mock = createMockTransport({ tokenSecret: "test-secret-123" });
		const recipient = await createRecipient(h.adapter, {
			name: "Accepted Seller",
			destination: { type: "mobile_money", phoneNumber: "0712345678" },
			mode: "manual",
		});
		await h.creditRecipient(recipient.id, 20_000);

		const payout = await h.withFixedNow(() =>
			initiateSplitPayout(
				h.ctx,
				{ recipientId: recipient.id, currency: DEFAULT_CURRENCY },
				h.defaultOptions,
			),
		);

		await h.withFixedNow(() =>
			dispatchSplitPayoutJob(
				h.ctx,
				{ splitPayoutId: payout!.id },
				h.defaultOptions,
				{ transport: mock.transport },
			),
		);

		expect(mock.sentPayouts).toHaveLength(1);
		const sent = mock.sentPayouts[0]!;
		const resultUrl = new URL(sent.resultUrl);
		const timeoutUrl = new URL(sent.timeoutUrl);

		expect(resultUrl.pathname).toBe(
			`/api/senly${SPLIT_MOBILE_MONEY_RESULT_PATH}`,
		);
		expect(timeoutUrl.pathname).toBe(
			`/api/senly${SPLIT_MOBILE_MONEY_TIMEOUT_PATH}`,
		);
		expect(resultUrl.searchParams.get("t")).toContain(payout!.id);
		expect(timeoutUrl.searchParams.get("t")).toBe(
			resultUrl.searchParams.get("t"),
		);

		const updated = await findSplitPayoutById(h.adapter, payout!.id);
		expect(updated).toMatchObject({
			status: "processing",
			providerOriginatorConversationId: payout!.id,
			providerConversationId: "AG_CONV_1",
		});

		expect(h.emittedEvents).toHaveLength(1);
		expect(h.emittedEvents[0]).toMatchObject({
			name: "split.payout.created",
			data: {
				splitPayout: {
					id: payout!.id,
					status: "processing",
				},
			},
		});
	});

	it("7. settles async result (success & failure) and timeout callbacks, records B2C account funds, and emits lifecycle events", async () => {
		const h = createHarness();
		const mock = createMockTransport();
		const recipient = await createRecipient(h.adapter, {
			name: "Callback Seller",
			destination: { type: "mobile_money", phoneNumber: "0712345678" },
			mode: "instant",
		});
		await h.creditRecipient(recipient.id, 60_000);

		const pSuccess = await h.withFixedNow(() =>
			initiateSplitPayout(
				h.ctx,
				{
					recipientId: recipient.id,
					currency: DEFAULT_CURRENCY,
					amount: 20_000,
				},
				h.defaultOptions,
			),
		);
		const pFail = await h.withFixedNow(() =>
			initiateSplitPayout(
				h.ctx,
				{
					recipientId: recipient.id,
					currency: DEFAULT_CURRENCY,
					amount: 20_000,
				},
				h.defaultOptions,
			),
		);
		const pTimeout = await h.withFixedNow(() =>
			initiateSplitPayout(
				h.ctx,
				{
					recipientId: recipient.id,
					currency: DEFAULT_CURRENCY,
					amount: 20_000,
				},
				h.defaultOptions,
			),
		);

		for (const p of [pSuccess!, pFail!, pTimeout!]) {
			await h.withFixedNow(() =>
				dispatchSplitPayoutJob(
					h.ctx,
					{ splitPayoutId: p.id },
					h.defaultOptions,
					{ transport: mock.transport },
				),
			);
		}
		h.emittedEvents.length = 0;
		h.enqueuedJobs.length = 0;

		const s1 = await findSplitPayoutById(h.adapter, pSuccess!.id);
		const resSuccess = await h.withFixedNow(() =>
			settleSplitPayoutCallback(
				h.ctx,
				{
					kind: "result",
					body: {
						originatorConversationId: s1!.providerOriginatorConversationId!,
						conversationId: s1!.providerConversationId!,
						success: true,
						providerCode: "0",
						providerMessage: "Success",
						transactionId: "MPE999888",
						payment: {
							amount: 20_000,
							currency: Currency.KES,
							recipient: "+254712345678",
						},
						completedAt: Date.parse("2026-12-10T10:10:00.000Z"),
						fundingBalance: {
							available: { amount: 500_000, currency: Currency.KES },
							recordedAt: Date.parse("2026-12-10T10:10:00.000Z"),
						},
					},
				},
				h.defaultOptions,
				{ transport: mock.transport },
			),
		);
		expect(resSuccess).toEqual({ handled: true });
		expect(mock.recordedFunds).toHaveLength(1);
		expect(mock.recordedFunds[0]).toMatchObject({
			available: { amount: 500_000, currency: Currency.KES },
			recordedAt: Date.parse("2026-12-10T10:10:00.000Z"),
		});
		expect(await findSplitPayoutById(h.adapter, pSuccess!.id)).toMatchObject({
			status: "succeeded",
			providerTransactionId: "MPE999888",
		});

		const s2 = await findSplitPayoutById(h.adapter, pFail!.id);
		const resFail = await h.withFixedNow(() =>
			settleSplitPayoutCallback(
				h.ctx,
				{
					kind: "result",
					body: {
						originatorConversationId: s2!.providerOriginatorConversationId!,
						conversationId: s2!.providerConversationId!,
						success: false,
						providerCode: "1",
						providerMessage: "Insufficient funds",
						transactionId: null,
						fundingBalance: {
							available: { amount: 100, currency: Currency.KES },
							recordedAt: Date.parse("2026-12-10T10:10:00.000Z"),
						},
						retryable: true,
					},
				},
				h.defaultOptions,
				{ transport: mock.transport, retryDelayMs: 30_000 },
			),
		);
		expect(resFail).toEqual({ handled: true });
		expect(mock.recordedFunds).toHaveLength(2);
		expect(await findSplitPayoutById(h.adapter, pFail!.id)).toMatchObject({
			status: "failed",
			failureCode: "1",
			retryable: true,
		});

		const s3 = await findSplitPayoutById(h.adapter, pTimeout!.id);
		const resTimeout = await h.withFixedNow(() =>
			settleSplitPayoutCallback(
				h.ctx,
				{
					kind: "timeout",
					body: {
						originatorConversationId: s3!.providerOriginatorConversationId!,
						conversationId: s3!.providerConversationId!,
						providerCode: "B2C_QUEUE_TIMEOUT",
						providerMessage: "Queue timeout",
					},
				},
				h.defaultOptions,
				{ transport: mock.transport, retryDelayMs: 30_000 },
			),
		);
		expect(resTimeout).toEqual({ handled: true });
		expect(await findSplitPayoutById(h.adapter, pTimeout!.id)).toMatchObject({
			status: "failed",
			failureCode: "B2C_QUEUE_TIMEOUT",
			retryable: true,
		});

		expect(h.emittedEvents.map((e) => e.name)).toEqual([
			"split.payout.succeeded",
			"split.payout.failed",
			"split.payout.failed",
		]);
		expect(h.enqueuedJobs).toHaveLength(2);
		expect(h.enqueuedJobs.map((j) => j.name)).toEqual([
			SPLIT_JOB_RETRY_AUTOMATIC_PAYOUT,
			SPLIT_JOB_RETRY_AUTOMATIC_PAYOUT,
		]);
	});

	it("8. Review Focus #2: replaying ResultURL or QueueTimeOutURL after terminal status returns { handled: false } with zero writes or events", async () => {
		const h = createHarness();
		const mock = createMockTransport();
		const recipient = await createRecipient(h.adapter, {
			name: "Idempotent Seller",
			destination: { type: "mobile_money", phoneNumber: "0712345678" },
			mode: "manual",
		});
		await h.creditRecipient(recipient.id, 30_000);

		const p1 = await h.withFixedNow(() =>
			initiateSplitPayout(
				h.ctx,
				{
					recipientId: recipient.id,
					currency: DEFAULT_CURRENCY,
					amount: 10_000,
				},
				h.defaultOptions,
			),
		);
		const p2 = await h.withFixedNow(() =>
			initiateSplitPayout(
				h.ctx,
				{
					recipientId: recipient.id,
					currency: DEFAULT_CURRENCY,
					amount: 10_000,
				},
				h.defaultOptions,
			),
		);

		await h.withFixedNow(() =>
			dispatchSplitPayoutJob(
				h.ctx,
				{ splitPayoutId: p1!.id },
				h.defaultOptions,
				{ transport: mock.transport },
			),
		);
		await h.withFixedNow(() =>
			dispatchSplitPayoutJob(
				h.ctx,
				{ splitPayoutId: p2!.id },
				h.defaultOptions,
				{ transport: mock.transport },
			),
		);

		const s1 = await findSplitPayoutById(h.adapter, p1!.id);
		const s2 = await findSplitPayoutById(h.adapter, p2!.id);

		await h.withFixedNow(() =>
			settleSplitPayoutCallback(
				h.ctx,
				{
					kind: "result",
					body: {
						originatorConversationId: s1!.providerOriginatorConversationId!,
						conversationId: s1!.providerConversationId!,
						success: true,
						providerCode: "0",
						providerMessage: "OK",
						transactionId: "TXN1",
						payment: {
							amount: 10_000,
							currency: Currency.KES,
							recipient: "+254712345678",
						},
						completedAt: Date.parse("2026-12-10T10:10:00.000Z"),
					},
				},
				h.defaultOptions,
				{ transport: mock.transport },
			),
		);
		await h.withFixedNow(() =>
			settleSplitPayoutCallback(
				h.ctx,
				{
					kind: "timeout",
					body: {
						originatorConversationId: s2!.providerOriginatorConversationId!,
						conversationId: s2!.providerConversationId!,
						providerCode: "B2C_QUEUE_TIMEOUT",
						providerMessage: "Timed out",
					},
				},
				h.defaultOptions,
				{ transport: mock.transport },
			),
		);

		const entriesBefore = await findAllLedgerEntriesByRecipient(h.adapter, {
			recipientId: recipient.id,
			currency: DEFAULT_CURRENCY,
		});
		const eventsCountBefore = h.emittedEvents.length;

		const replayResult = await h.withFixedNow(() =>
			settleSplitPayoutCallback(
				h.ctx,
				{
					kind: "result",
					body: {
						originatorConversationId: s1!.providerOriginatorConversationId!,
						conversationId: s1!.providerConversationId!,
						success: false,
						providerCode: "1",
						providerMessage: "Late failure",
						transactionId: null,
					},
				},
				h.defaultOptions,
				{ transport: mock.transport },
			),
		);
		const replayTimeout = await h.withFixedNow(() =>
			settleSplitPayoutCallback(
				h.ctx,
				{
					kind: "timeout",
					body: {
						originatorConversationId: s1!.providerOriginatorConversationId!,
						conversationId: s1!.providerConversationId!,
						providerCode: "B2C_QUEUE_TIMEOUT",
						providerMessage: "Late timeout",
					},
				},
				h.defaultOptions,
				{ transport: mock.transport },
			),
		);
		const replayFailed = await h.withFixedNow(() =>
			settleSplitPayoutCallback(
				h.ctx,
				{
					kind: "result",
					body: {
						originatorConversationId: s2!.providerOriginatorConversationId!,
						conversationId: s2!.providerConversationId!,
						success: true,
						providerCode: "0",
						providerMessage: "Late success",
						transactionId: "LATE_TX",
						payment: {
							amount: 10_000,
							currency: Currency.KES,
							recipient: "+254712345678",
						},
						completedAt: Date.parse("2026-12-10T10:10:00.000Z"),
					},
				},
				h.defaultOptions,
				{ transport: mock.transport },
			),
		);

		expect(replayResult).toEqual({ handled: false });
		expect(replayTimeout).toEqual({ handled: false });
		expect(replayFailed).toEqual({ handled: false });

		const entriesAfter = await findAllLedgerEntriesByRecipient(h.adapter, {
			recipientId: recipient.id,
			currency: DEFAULT_CURRENCY,
		});
		expect(entriesAfter).toHaveLength(entriesBefore.length);
		expect(h.emittedEvents).toHaveLength(eventsCountBefore + 1);
		expect(h.emittedEvents.at(-1)).toMatchObject({
			name: "split.payout.review_required",
			data: {
				reason: "late_success_after_failure",
				splitPayout: { id: p2!.id },
			},
		});
		expect((await findSplitPayoutById(h.adapter, p1!.id))?.status).toBe(
			"succeeded",
		);
		expect((await findSplitPayoutById(h.adapter, p2!.id))?.status).toBe(
			"failed",
		);
	});

	it("9. Review Focus #3: rejects missing, tampered, wrong-payout, or expired ?t= token with 401 before mutating split_payouts", async () => {
		const initialNow = new Date("2026-12-10T10:00:00.000Z");
		const h = createHarness({ initialNow });
		const mock = createMockTransport({ tokenSecret: "strict-secret" });
		const recipient = await createRecipient(h.adapter, {
			name: "Secured Seller",
			destination: { type: "mobile_money", phoneNumber: "0712345678" },
			mode: "manual",
		});
		await h.creditRecipient(recipient.id, 30_000);

		const payout = await h.withFixedNow(() =>
			initiateSplitPayout(
				h.ctx,
				{
					recipientId: recipient.id,
					currency: DEFAULT_CURRENCY,
					amount: 10_000,
				},
				h.defaultOptions,
			),
		);
		h.enqueuedJobs.length = 0;
		await h.withFixedNow(() =>
			dispatchSplitPayoutJob(
				h.ctx,
				{ splitPayoutId: payout!.id },
				h.defaultOptions,
				{ transport: mock.transport },
			),
		);
		const stored = await findSplitPayoutById(h.adapter, payout!.id);
		const validToken = new URL(mock.sentPayouts[0]!.resultUrl).searchParams.get(
			"t",
		);
		expect(validToken).toBeTruthy();

		const callbackBody = {
			originatorConversationId: stored!.providerOriginatorConversationId!,
			conversationId: stored!.providerConversationId!,
			success: true,
			providerCode: "0",
			providerMessage: "OK",
			transactionId: "TXN_SEC",
			payment: {
				amount: 10_000,
				currency: Currency.KES,
				recipient: "+254712345678",
			},
			completedAt: Date.parse("2026-12-10T10:10:00.000Z"),
		};

		await expect(
			h.withFixedNow(() =>
				settleSplitPayoutCallback(
					h.ctx,
					{ kind: "result", body: callbackBody, token: null },
					h.defaultOptions,
					{ transport: mock.transport },
				),
			),
		).rejects.toMatchObject({ statusCode: 401 });

		await expect(
			h.withFixedNow(() =>
				settleSplitPayoutCallback(
					h.ctx,
					{
						kind: "result",
						body: callbackBody,
						token: `${validToken}tampered`,
					},
					h.defaultOptions,
					{ transport: mock.transport },
				),
			),
		).rejects.toMatchObject({ statusCode: 401 });

		const otherPayoutToken = mock.transport.signCallbackToken(
			"sppo_other_payout",
			initialNow,
		);
		await expect(
			h.withFixedNow(() =>
				settleSplitPayoutCallback(
					h.ctx,
					{ kind: "result", body: callbackBody, token: otherPayoutToken },
					h.defaultOptions,
					{ transport: mock.transport },
				),
			),
		).rejects.toMatchObject({ statusCode: 401 });

		h.setNow(new Date("2026-12-11T12:00:00.000Z"));
		await expect(
			h.withFixedNow(() =>
				settleSplitPayoutCallback(
					h.ctx,
					{ kind: "result", body: callbackBody, token: validToken },
					h.defaultOptions,
					{ transport: mock.transport },
				),
			),
		).rejects.toMatchObject({ statusCode: 401 });

		const untouched = await findSplitPayoutById(h.adapter, payout!.id);
		expect(untouched?.status).toBe("processing");
		expect(untouched?.providerTransactionId).toBeNull();
		const entries = await findAllLedgerEntriesByRecipient(h.adapter, {
			recipientId: recipient.id,
			currency: DEFAULT_CURRENCY,
		});
		expect(entries.filter((e) => e.kind === "payout_settled")).toHaveLength(0);
	});

	it("10. retrySplitPayout rejects non-retryable/non-failed rows and creates an immutable new sppo_ row floored to min(failed.grossAmount, currentAvailable)", async () => {
		const h = createHarness();
		const mock = createMockTransport();
		const recipient = await createRecipient(h.adapter, {
			name: "Retry Seller",
			destination: { type: "mobile_money", phoneNumber: "0712345678" },
			mode: "manual",
		});
		await h.creditRecipient(recipient.id, 30_000);

		const pendingPayout = await h.withFixedNow(() =>
			initiateSplitPayout(
				h.ctx,
				{
					recipientId: recipient.id,
					currency: DEFAULT_CURRENCY,
					amount: 10_000,
				},
				h.defaultOptions,
			),
		);
		await expect(
			h.withFixedNow(() =>
				retrySplitPayout(
					h.ctx,
					{ splitPayoutId: pendingPayout!.id },
					h.defaultOptions,
				),
			),
		).rejects.toMatchObject({ code: "SPLIT_PAYOUT_NOT_RETRYABLE" });

		mock.setSendImpl(async () => {
			throw new ApiError("Invalid recipient", "payout_recipient_rejected", 400);
		});
		await h.withFixedNow(() =>
			dispatchSplitPayoutJob(
				h.ctx,
				{ splitPayoutId: pendingPayout!.id },
				h.defaultOptions,
				{ transport: mock.transport },
			),
		);
		const nonRetryable = await findSplitPayoutById(
			h.adapter,
			pendingPayout!.id,
		);
		expect(nonRetryable?.status).toBe("failed");
		expect(nonRetryable?.retryable).toBe(false);

		await expect(
			h.withFixedNow(() =>
				retrySplitPayout(
					h.ctx,
					{ splitPayoutId: pendingPayout!.id },
					h.defaultOptions,
				),
			),
		).rejects.toMatchObject({ code: "SPLIT_PAYOUT_NOT_RETRYABLE" });

		const retryableOriginal = await h.withFixedNow(() =>
			initiateSplitPayout(
				h.ctx,
				{
					recipientId: recipient.id,
					currency: DEFAULT_CURRENCY,
					amount: 20_000,
				},
				h.defaultOptions,
			),
		);
		mock.setShortfall({
			available: { amount: 0, currency: Currency.KES },
			recordedAt: Date.parse("2026-12-10T10:00:00.000Z"),
		});
		await h.withFixedNow(() =>
			dispatchSplitPayoutJob(
				h.ctx,
				{ splitPayoutId: retryableOriginal!.id },
				h.defaultOptions,
				{ transport: mock.transport },
			),
		);
		const failedBeforeRetry = await findSplitPayoutById(
			h.adapter,
			retryableOriginal!.id,
		);
		expect(failedBeforeRetry?.status).toBe("failed");
		expect(failedBeforeRetry?.retryable).toBe(true);

		await appendLedgerEntry(h.adapter, {
			recipientId: recipient.id,
			currency: DEFAULT_CURRENCY,
			kind: "refund_debit",
			amount: -15_650,
			idempotencyKey: "refund:re_1:seller",
			createdAt: new Date("2026-12-10T10:02:00.000Z"),
		});
		h.enqueuedJobs.length = 0;

		const retried = await h.withFixedNow(() =>
			retrySplitPayout(
				h.ctx,
				{ splitPayoutId: retryableOriginal!.id },
				h.defaultOptions,
			),
		);

		expect(retried.id).not.toBe(retryableOriginal!.id);
		expect(retried.id.startsWith("sppo_")).toBe(true);
		expect(retried).toMatchObject({
			recipientId: recipient.id,
			currency: DEFAULT_CURRENCY,
			grossAmount: 14_300,
			feeAmount: 0,
			netAmount: 14_300,
			status: "pending",
			retriedFromId: retryableOriginal!.id,
		});

		const failedAfterRetry = await findSplitPayoutById(
			h.adapter,
			retryableOriginal!.id,
		);
		expect(failedAfterRetry).toEqual(failedBeforeRetry);

		expect(h.enqueuedJobs).toHaveLength(1);
		expect(h.enqueuedJobs[0]).toMatchObject({
			name: SPLIT_JOB_DISPATCH_PAYOUT,
			payload: { splitPayoutId: retried.id, automatic: false },
			options: { jobId: `split-payout-${retried.id}` },
		});
	});

	it("11. resolves the configured Daraja transport, sends in whole shillings and verifies callbacks", async () => {
		const h = createHarness();
		const fixture = await darajaPayouts(h);
		try {
			const { transport, sentRequests } = fixture;
			const autoResolved = transport;
			expect(autoResolved.hasCallbackTokenSecret()).toBe(true);
			expect(autoResolved.isAllowedCallbackIp("196.201.214.200")).toBe(true);
			expect(autoResolved.isAllowedCallbackIp("1.2.3.4")).toBe(false);

			const at = new Date("2026-12-10T10:00:00.000Z");
			const token = autoResolved.signCallbackToken("sppo_test_1", at);
			expect(token).not.toBeNull();
			expect(autoResolved.verifyCallbackToken(token, at)).toBe("sppo_test_1");
			expect(
				autoResolved.verifyCallbackToken(
					token,
					new Date("2026-12-12T10:00:00.000Z"),
				),
			).toBeNull();

			const ack = await transport.sendPayout({
				originatorConversationId: "sppo_test_1",
				phoneNumber: "+254712345678",
				currency: DEFAULT_CURRENCY,
				amount: 10_000,
				remarks: "Split payout sppo_test_1",
				resultUrl: `https://api.example.com/api/senly${SPLIT_MOBILE_MONEY_RESULT_PATH}`,
				timeoutUrl: `https://api.example.com/api/senly${SPLIT_MOBILE_MONEY_TIMEOUT_PATH}`,
			});
			expect(ack).toEqual({
				originatorConversationId: "sppo_test_1",
				conversationId: "AG_20261210_001",
			});
			expect(sentRequests).toHaveLength(1);
			expect(sentRequests[0]).toMatchObject({
				Amount: 100,
				PartyB: "254712345678",
			});

			const parsed = transport.parseResultCallback({
				Result: {
					ResultType: 0,
					ResultCode: 0,
					ResultDesc: "The service request is processed successfully.",
					OriginatorConversationID: "sppo_test_1",
					ConversationID: "AG_20261210_001",
					TransactionID: "UBK1234567",
					ResultParameters: {
						ResultParameter: [
							{ Key: "TransactionReceipt", Value: "UBK1234567" },
							{ Key: "TransactionAmount", Value: 100 },
							{
								Key: "ReceiverPartyPublicName",
								Value: "254712345678 - Test Recipient",
							},
							{
								Key: "TransactionCompletedDateTime",
								Value: "10.12.2026 13:05:00",
							},
							{ Key: "B2CUtilityAccountAvailableFunds", Value: "50.00" },
							{ Key: "B2CWorkingAccountAvailableFunds", Value: "200.00" },
							{ Key: "B2CChargesPaidAccountAvailableFunds", Value: "-10.00" },
						],
					},
				},
			});
			expect(parsed).toMatchObject({
				originatorConversationId: "sppo_test_1",
				conversationId: "AG_20261210_001",
				success: true,
				providerCode: "0",
				transactionId: "UBK1234567",
				fundingBalance: {
					available: { amount: 5_000, currency: Currency.KES },
				},
			});

			if (!parsed.fundingBalance)
				throw Error("Expected Daraja funding balance");
			const recordedAt = Date.now();
			await transport.recordAccountFunds({
				...parsed.fundingBalance,
				recordedAt,
			});
			await transport.recordAccountFunds({
				available: { amount: 1, currency: Currency.USD },
				recordedAt,
			});
			expect(
				await transport.findBalanceShortfall({
					amount: 10_000,
					currency: Currency.USD,
				}),
			).toBeNull();
			const shortfall = await transport.findBalanceShortfall({
				currency: DEFAULT_CURRENCY,
				amount: 10_000,
			});
			expect(shortfall).not.toBeNull();
			expect(shortfall?.available).toEqual({
				amount: 5_000,
				currency: Currency.KES,
			});
			expect(
				await transport.findBalanceShortfall({
					amount: 4_000,
					currency: DEFAULT_CURRENCY,
				}),
			).toBeNull();

			const parsedTimeout = transport.parseTimeoutCallback({
				Result: {
					OriginatorConversationID: "sppo_test_1",
					ConversationID: "AG_20261210_001",
				},
			});
			expect(parsedTimeout).toMatchObject({
				originatorConversationId: "sppo_test_1",
				conversationId: "AG_20261210_001",
			});

			const permanent = transport.classifySendFailure(
				new ApiError("Bad phone", "invalid_phone_number", 400),
			);
			expect(permanent).toEqual({
				outcome: "rejected",
				failureCode: "invalid_phone_number",
				retryable: false,
			});

			expect(
				transport.classifySendFailure(
					new ApiError("Duplicate", "duplicate_transaction", 400, {
						provider_code: "500.002.1001",
					}),
				),
			).toMatchObject({ outcome: "unknown", retryable: false });
			expect(transport.verifyCallbackToken(token, at, "timeout")).toBeNull();
			const transient = transport.classifySendFailure(
				new ApiError("Rate limited", "rate_limit_exceeded", 429),
			);
			expect(transient).toEqual({
				outcome: "rejected",
				failureCode: "rate_limit_exceeded",
				retryable: true,
			});

			const ambiguous = transport.classifySendFailure(
				new Error("socket hang up"),
			);
			expect(ambiguous).toEqual({
				outcome: "unknown",
				failureCode: "Error",
				retryable: false,
			});

			const duplicateOriginator = transport.classifySendFailure(
				new ApiError("Duplicate originator", "duplicate_transaction", 500, {
					provider_code: "500.002.1001",
				}),
			);
			expect(duplicateOriginator).toEqual({
				outcome: "unknown",
				failureCode: "500.002.1001",
				retryable: false,
			});
		} finally {
			await fixture.close();
		}
	});

	it("12. replays idempotencyKey without duplicate reservations and enforces limits in dispatchSplitPayoutJob without double-counting self", async () => {
		const h = createHarness();
		const mock = createMockTransport();
		const recipient = await createRecipient(h.adapter, {
			name: "Edge Case Seller",
			destination: { type: "mobile_money", phoneNumber: "0712345678" },
			mode: "manual",
		});
		await h.creditRecipient(recipient.id, 100_000);

		const optionsAtLimit = resolveSplitsOptions({
			maxAmount: [{ amount: 50_000, currency: DEFAULT_CURRENCY }],
			dailyLimit: [{ amount: 50_000, currency: DEFAULT_CURRENCY }],
		});

		const first = await h.withFixedNow(() =>
			initiateSplitPayout(
				h.ctx,
				{
					recipientId: recipient.id,
					currency: DEFAULT_CURRENCY,
					amount: 50_000,
					idempotencyKey: "idem_payout_1",
				},
				optionsAtLimit,
			),
		);
		const replay = await h.withFixedNow(() =>
			initiateSplitPayout(
				h.ctx,
				{
					recipientId: recipient.id,
					currency: DEFAULT_CURRENCY,
					amount: 50_000,
					idempotencyKey: "idem_payout_1",
				},
				optionsAtLimit,
			),
		);
		expect(replay?.id).toBe(first?.id);
		expect(h.enqueuedJobs).toHaveLength(2);
		expect(new Set(h.enqueuedJobs.map((job) => job.options?.jobId))).toEqual(
			new Set([`split-payout-${first!.id}`]),
		);

		await h.withFixedNow(() =>
			dispatchSplitPayoutJob(
				h.ctx,
				{ splitPayoutId: first!.id },
				optionsAtLimit,
				{ transport: mock.transport },
			),
		);
		expect((await findSplitPayoutById(h.adapter, first!.id))?.status).toBe(
			"processing",
		);

		const second = await h.withFixedNow(() =>
			initiateSplitPayout(
				h.ctx,
				{
					recipientId: recipient.id,
					currency: DEFAULT_CURRENCY,
					amount: 30_000,
				},
				h.defaultOptions,
			),
		);
		const tightened = resolveSplitsOptions({
			maxAmount: [{ amount: 20_000, currency: DEFAULT_CURRENCY }],
		});
		await h.withFixedNow(() =>
			dispatchSplitPayoutJob(h.ctx, { splitPayoutId: second!.id }, tightened, {
				transport: mock.transport,
			}),
		);
		expect(await findSplitPayoutById(h.adapter, second!.id)).toMatchObject({
			status: "failed",
			failureCode: "SPLIT_PAYOUT_ABOVE_LIMIT",
			retryable: false,
		});
	});

	it("13. persists providerOriginatorConversationId pre-send, prevents duplicate sends, and keeps ambiguous transport failures processing for callback settlement", async () => {
		const h = createHarness({ yieldOnFindMany: true });
		const mock = createMockTransport();
		const recipient = await createRecipient(h.adapter, {
			name: "Timeout Seller",
			destination: { type: "mobile_money", phoneNumber: "0712345678" },
			mode: "instant",
		});
		await h.creditRecipient(recipient.id, 25_000);

		const payout = await h.withFixedNow(() =>
			initiateSplitPayout(
				h.ctx,
				{
					recipientId: recipient.id,
					currency: DEFAULT_CURRENCY,
					automatic: true,
				},
				h.defaultOptions,
			),
		);
		h.enqueuedJobs.length = 0;

		let persistedBeforeSend: string | null = null;
		let statusBeforeSend: string | null = null;
		mock.setSendImpl(async () => {
			const inFlight = await findSplitPayoutById(h.adapter, payout!.id);
			persistedBeforeSend = inFlight?.providerOriginatorConversationId ?? null;
			statusBeforeSend = inFlight?.status ?? null;
			throw new Error("ETIMEDOUT");
		});

		await h.withFixedNow(() =>
			Promise.all([
				dispatchSplitPayoutJob(
					h.ctx,
					{ splitPayoutId: payout!.id, automatic: true },
					h.defaultOptions,
					{ transport: mock.transport },
				),
				dispatchSplitPayoutJob(
					h.ctx,
					{ splitPayoutId: payout!.id, automatic: true },
					h.defaultOptions,
					{ transport: mock.transport },
				),
			]),
		);

		expect(mock.sentPayouts).toHaveLength(1);
		expect(persistedBeforeSend).toBe(payout!.id);
		expect(statusBeforeSend).toBe("processing");

		const afterUnknown = await findSplitPayoutById(h.adapter, payout!.id);
		expect(afterUnknown).toMatchObject({
			status: "processing",
			providerOriginatorConversationId: payout!.id,
			providerConversationId: null,
			failureCode: null,
		});

		const entriesAfterUnknown = await findAllLedgerEntriesByRecipient(
			h.adapter,
			{ recipientId: recipient.id, currency: DEFAULT_CURRENCY },
		);
		expect(
			entriesAfterUnknown.filter((e) => e.kind === "payout_released"),
		).toHaveLength(0);
		expect(h.emittedEvents).toHaveLength(0);
		expect(h.enqueuedJobs).toHaveLength(0);

		const settled = await h.withFixedNow(() =>
			settleSplitPayoutCallback(
				h.ctx,
				{
					kind: "result",
					body: {
						originatorConversationId: payout!.id,
						conversationId: "AG_LATE_CONV",
						success: true,
						providerCode: "0",
						providerMessage: "Succeeded after timeout",
						transactionId: "TXN_AFTER_TIMEOUT",
						payment: {
							amount: 25_000,
							currency: Currency.KES,
							recipient: "+254712345678",
						},
						completedAt: Date.parse("2026-12-10T10:10:00.000Z"),
					},
				},
				h.defaultOptions,
				{ transport: mock.transport },
			),
		);
		expect(settled).toEqual({ handled: true });
		expect(await findSplitPayoutById(h.adapter, payout!.id)).toMatchObject({
			status: "succeeded",
			providerTransactionId: "TXN_AFTER_TIMEOUT",
		});
		expect(h.emittedEvents.map((e) => e.name)).toEqual([
			"split.payout.succeeded",
		]);
	});

	it("14. rejects duplicate sequential and concurrent retries on the same failed payout", async () => {
		const h = createHarness({ yieldOnFindMany: true });
		const mock = createMockTransport();
		mock.setShortfall({
			available: { amount: 0, currency: Currency.KES },
			recordedAt: Date.parse("2026-12-10T10:00:00.000Z"),
		});
		const recipient = await createRecipient(h.adapter, {
			name: "Single Retry Seller",
			destination: { type: "mobile_money", phoneNumber: "0712345678" },
			mode: "manual",
		});
		await h.creditRecipient(recipient.id, 100_000);

		const original = await h.withFixedNow(() =>
			initiateSplitPayout(
				h.ctx,
				{
					recipientId: recipient.id,
					currency: DEFAULT_CURRENCY,
					amount: 20_000,
				},
				h.defaultOptions,
			),
		);
		await h.withFixedNow(() =>
			dispatchSplitPayoutJob(
				h.ctx,
				{ splitPayoutId: original!.id },
				h.defaultOptions,
				{ transport: mock.transport },
			),
		);

		const concurrentResults = await h.withFixedNow(() =>
			Promise.allSettled([
				retrySplitPayout(
					h.ctx,
					{ splitPayoutId: original!.id },
					h.defaultOptions,
				),
				retrySplitPayout(
					h.ctx,
					{ splitPayoutId: original!.id },
					h.defaultOptions,
				),
			]),
		);

		const fulfilled = concurrentResults.filter((r) => r.status === "fulfilled");
		const rejected = concurrentResults.filter((r) => r.status === "rejected");
		expect(fulfilled).toHaveLength(1);
		expect(rejected).toHaveLength(1);
		expect(
			rejected[0]?.status === "rejected" ? rejected[0].reason : null,
		).toMatchObject({ code: "SPLIT_PAYOUT_NOT_RETRYABLE" });

		await expect(
			h.withFixedNow(() =>
				retrySplitPayout(
					h.ctx,
					{ splitPayoutId: original!.id },
					h.defaultOptions,
				),
			),
		).rejects.toMatchObject({ code: "SPLIT_PAYOUT_NOT_RETRYABLE" });
	});

	it("15. rejects conversationId mismatch and scopes attestedSplitPayoutId fallback to callbacks without conversation IDs", async () => {
		const initialNow = new Date("2026-12-10T10:00:00.000Z");
		const h = createHarness({ initialNow });
		const mock = createMockTransport({ tokenSecret: "conv-secret" });
		const recipient = await createRecipient(h.adapter, {
			name: "Conv Match Seller",
			destination: { type: "mobile_money", phoneNumber: "0712345678" },
			mode: "manual",
		});
		await h.creditRecipient(recipient.id, 30_000);

		const payout = await h.withFixedNow(() =>
			initiateSplitPayout(
				h.ctx,
				{
					recipientId: recipient.id,
					currency: DEFAULT_CURRENCY,
					amount: 10_000,
				},
				h.defaultOptions,
			),
		);
		h.enqueuedJobs.length = 0;
		await h.withFixedNow(() =>
			dispatchSplitPayoutJob(
				h.ctx,
				{ splitPayoutId: payout!.id },
				h.defaultOptions,
				{ transport: mock.transport },
			),
		);
		const stored = await findSplitPayoutById(h.adapter, payout!.id);
		const validToken = new URL(mock.sentPayouts[0]!.resultUrl).searchParams.get(
			"t",
		);
		h.emittedEvents.length = 0;

		const mismatchedConv = await h.withFixedNow(() =>
			settleSplitPayoutCallback(
				h.ctx,
				{
					kind: "result",
					token: validToken,
					body: {
						originatorConversationId: stored!.providerOriginatorConversationId!,
						conversationId: "AG_WRONG_CONVERSATION",
						success: true,
						providerCode: "0",
						providerMessage: "Mismatched conv",
						transactionId: "TXN_BAD_CONV",
						payment: {
							amount: 10_000,
							currency: Currency.KES,
							recipient: "+254712345678",
						},
						completedAt: Date.parse("2026-12-10T10:10:00.000Z"),
					},
				},
				h.defaultOptions,
				{ transport: mock.transport },
			),
		);
		expect(mismatchedConv).toEqual({ handled: false });

		const unknownConvWithToken = await h.withFixedNow(() =>
			settleSplitPayoutCallback(
				h.ctx,
				{
					kind: "result",
					token: validToken,
					body: {
						originatorConversationId: "unknown_originator_id",
						conversationId: "unknown_conv_id",
						success: true,
						providerCode: "0",
						providerMessage: "Unknown conv",
						transactionId: "TXN_UNKNOWN",
						payment: {
							amount: 10_000,
							currency: Currency.KES,
							recipient: "+254712345678",
						},
						completedAt: Date.parse("2026-12-10T10:10:00.000Z"),
					},
				},
				h.defaultOptions,
				{ transport: mock.transport },
			),
		);
		expect(unknownConvWithToken).toEqual({ handled: false });
		expect((await findSplitPayoutById(h.adapter, payout!.id))?.status).toBe(
			"processing",
		);

		const minimalTimeout = await h.withFixedNow(() =>
			settleSplitPayoutCallback(
				h.ctx,
				{
					kind: "timeout",
					token: validToken,
					body: {
						originatorConversationId: null,
						conversationId: null,
						providerCode: "B2C_QUEUE_TIMEOUT",
						providerMessage: "Minimal timeout",
					},
				},
				h.defaultOptions,
				{ transport: mock.transport },
			),
		);
		expect(minimalTimeout).toEqual({ handled: true });
		expect((await findSplitPayoutById(h.adapter, payout!.id))?.status).toBe(
			"failed",
		);
	});

	it("16. isolates recordAccountFunds failures so webhook events and automatic retry jobs are never dropped", async () => {
		const h = createHarness();
		const mock = createMockTransport();
		mock.setRecordFundsImpl(async () => {
			throw new Error("Redis unavailable");
		});
		const recipient = await createRecipient(h.adapter, {
			name: "Resilient Seller",
			destination: { type: "mobile_money", phoneNumber: "0712345678" },
			mode: "instant",
		});
		await h.creditRecipient(recipient.id, 40_000);

		const p1 = await h.withFixedNow(() =>
			initiateSplitPayout(
				h.ctx,
				{
					recipientId: recipient.id,
					currency: DEFAULT_CURRENCY,
					amount: 15_000,
				},
				h.defaultOptions,
			),
		);
		const p2 = await h.withFixedNow(() =>
			initiateSplitPayout(
				h.ctx,
				{
					recipientId: recipient.id,
					currency: DEFAULT_CURRENCY,
					amount: 15_000,
				},
				h.defaultOptions,
			),
		);

		await h.withFixedNow(() =>
			dispatchSplitPayoutJob(
				h.ctx,
				{ splitPayoutId: p1!.id },
				h.defaultOptions,
				{ transport: mock.transport },
			),
		);
		await h.withFixedNow(() =>
			dispatchSplitPayoutJob(
				h.ctx,
				{ splitPayoutId: p2!.id },
				h.defaultOptions,
				{ transport: mock.transport },
			),
		);
		h.emittedEvents.length = 0;
		h.enqueuedJobs.length = 0;

		const s1 = await findSplitPayoutById(h.adapter, p1!.id);
		const resSuccess = await h.withFixedNow(() =>
			settleSplitPayoutCallback(
				h.ctx,
				{
					kind: "result",
					body: {
						originatorConversationId: s1!.providerOriginatorConversationId!,
						conversationId: s1!.providerConversationId!,
						success: true,
						providerCode: "0",
						providerMessage: "OK",
						transactionId: "TXN_OK_CACHE_FAIL",
						payment: {
							amount: 15_000,
							currency: Currency.KES,
							recipient: "+254712345678",
						},
						completedAt: Date.parse("2026-12-10T10:10:00.000Z"),
						fundingBalance: {
							available: { amount: 50_000, currency: Currency.KES },
							recordedAt: Date.parse("2026-12-10T10:10:00.000Z"),
						},
					},
				},
				h.defaultOptions,
				{ transport: mock.transport },
			),
		);
		expect(resSuccess).toEqual({ handled: true });

		const s2 = await findSplitPayoutById(h.adapter, p2!.id);
		const resFail = await h.withFixedNow(() =>
			settleSplitPayoutCallback(
				h.ctx,
				{
					kind: "result",
					body: {
						originatorConversationId: s2!.providerOriginatorConversationId!,
						conversationId: s2!.providerConversationId!,
						success: false,
						providerCode: "1",
						providerMessage: "Insufficient funds",
						transactionId: null,
						fundingBalance: {
							available: { amount: 100, currency: Currency.KES },
							recordedAt: Date.parse("2026-12-10T10:10:00.000Z"),
						},
						retryable: true,
					},
				},
				h.defaultOptions,
				{ transport: mock.transport, retryDelayMs: 45_000 },
			),
		);
		expect(resFail).toEqual({ handled: true });

		expect(h.emittedEvents.map((e) => e.name)).toEqual([
			"split.payout.succeeded",
			"split.payout.failed",
		]);
		expect(h.enqueuedJobs).toHaveLength(1);
		expect(h.enqueuedJobs[0]).toMatchObject({
			name: SPLIT_JOB_RETRY_AUTOMATIC_PAYOUT,
			payload: { splitPayoutId: p2!.id },
			options: { delay: 45_000, jobId: `split-retry-${p2!.id}` },
		});
		expect(h.logger.warn).toHaveBeenCalledTimes(2);
	});

	it("17. resolves the current HTTPS tunnel URL and rejects missing callback URLs before sending", async () => {
		const h = createHarness();
		const recipient = await createRecipient(h.adapter, {
			name: "Tunnel Vendor",
			destination: { type: "mobile_money", phoneNumber: "0712345678" },
			mode: "instant",
		});
		await h.creditRecipient(recipient.id, 30_000);

		const fixture = await darajaPayouts(h);
		try {
			const { transport, sentRequests } = fixture;
			let currentBaseURL = "http://localhost:3000/api/senly";
			let currentTunnelURL: string | undefined =
				"https://edge-demo.trycloudflare.com";
			const dynamicCtx = partialFake<SenlyPluginContext>({
				pluginId: "splits",
				namespace: "splits",
				get baseURL() {
					return currentBaseURL;
				},
				get tunnelURL() {
					return currentTunnelURL;
				},
				options: partialFake<SenlyPluginContext["options"]>({
					redis: h.ctx.options?.redis,
				}),
				adapter: h.adapter,
				logger: h.logger,
				events: h.ctx.events,
				jobs: h.ctx.jobs,
			});

			const urls = buildSplitCallbackUrls(
				dynamicCtx,
				transport,
				"sppo_tunnel_1",
				new Date("2026-12-10T10:00:00.000Z"),
			);
			expect(urls.resultUrl.split("?")[0]).toBe(
				`https://edge-demo.trycloudflare.com/api/senly${SPLIT_MOBILE_MONEY_RESULT_PATH}`,
			);
			expect(urls.timeoutUrl.split("?")[0]).toBe(
				`https://edge-demo.trycloudflare.com/api/senly${SPLIT_MOBILE_MONEY_TIMEOUT_PATH}`,
			);

			const p1 = await h.withFixedNow(() =>
				initiateSplitPayout(
					dynamicCtx,
					{
						recipientId: recipient.id,
						currency: DEFAULT_CURRENCY,
						amount: 10_000,
					},
					h.defaultOptions,
				),
			);
			await h.withFixedNow(() =>
				dispatchSplitPayoutJob(
					dynamicCtx,
					{ splitPayoutId: p1!.id },
					h.defaultOptions,
					{ transport },
				),
			);

			expect(sentRequests[0]?.ResultURL.split("?")[0]).toBe(
				`https://edge-demo.trycloudflare.com/api/senly${SPLIT_MOBILE_MONEY_RESULT_PATH}`,
			);
			expect(
				new URL(sentRequests[0]!.ResultURL).searchParams.get("t"),
			).toBeTruthy();
			currentTunnelURL = "https://updated.trycloudflare.com";
			expect(
				new URL(
					buildSplitCallbackUrls(dynamicCtx, transport, p1!.id, new Date())
						.resultUrl,
				).host,
			).toBe("updated.trycloudflare.com");

			currentBaseURL = "";
			currentTunnelURL = undefined;
			expect(() =>
				buildSplitCallbackUrls(
					dynamicCtx,
					transport,
					"sppo_missing_url",
					new Date("2026-12-10T10:00:00.000Z"),
				),
			).toThrowError(
				expect.objectContaining({
					errorCode: "SPLIT_CALLBACK_URL_UNAVAILABLE",
					statusCode: 503,
				}),
			);

			h.enqueuedJobs.length = 0;
			const p2 = await h.withFixedNow(() =>
				initiateSplitPayout(
					dynamicCtx,
					{
						recipientId: recipient.id,
						currency: DEFAULT_CURRENCY,
						amount: 10_000,
					},
					h.defaultOptions,
				),
			);
			await h.withFixedNow(() =>
				dispatchSplitPayoutJob(
					dynamicCtx,
					{ splitPayoutId: p2!.id },
					h.defaultOptions,
					{ transport },
				),
			);

			const failed = await findSplitPayoutById(h.adapter, p2!.id);
			expect(failed).toMatchObject({
				status: "failed",
				failureCode: "SPLIT_CALLBACK_URL_UNAVAILABLE",
				retryable: false,
			});
			expect(
				h.enqueuedJobs.filter(
					(job) => job.name === SPLIT_JOB_RETRY_AUTOMATIC_PAYOUT,
				),
			).toHaveLength(0);
		} finally {
			await fixture.close();
		}
	});

	it("18. schedules bounded reconciliation on unknown send outcomes and settles Daraja TransactionStatusQuery callbacks", async () => {
		const h = createHarness();
		const recipient = await createRecipient(h.adapter, {
			name: "Reconcile Vendor",
			destination: { type: "mobile_money", phoneNumber: "0712345678" },
			mode: "manual",
		});
		await h.creditRecipient(recipient.id, 30_000);

		const fixture = await darajaPayouts(h, "ambiguous");
		try {
			const { transport: darajaTransport, queriedCalls } = fixture;
			const payout = await h.withFixedNow(() =>
				initiateSplitPayout(
					h.ctx,
					{
						recipientId: recipient.id,
						currency: DEFAULT_CURRENCY,
						amount: 10_000,
					},
					h.defaultOptions,
				),
			);
			h.enqueuedJobs.length = 0;
			await h.withFixedNow(() =>
				dispatchSplitPayoutJob(
					h.ctx,
					{ splitPayoutId: payout!.id },
					h.defaultOptions,
					{ transport: darajaTransport, reconcileDelayMs: 120_000 },
				),
			);

			expect(await findSplitPayoutById(h.adapter, payout!.id)).toMatchObject({
				status: "processing",
				providerOriginatorConversationId: payout!.id,
			});
			expect(h.enqueuedJobs).toEqual([
				{
					name: SPLIT_JOB_RECONCILE_PAYOUT,
					payload: { splitPayoutId: payout!.id, attempt: 1 },
					options: { delay: 120_000, jobId: `split-reconcile-${payout!.id}-1` },
				},
			]);

			h.enqueuedJobs.length = 0;
			await h.withFixedNow(() =>
				reconcileSplitPayoutStatusJob(
					h.ctx,
					{ splitPayoutId: payout!.id, attempt: 1 },
					h.defaultOptions,
					{ transport: darajaTransport, reconcileDelayMs: 120_000 },
				),
			);
			expect(queriedCalls).toHaveLength(1);
			expect(queriedCalls[0]?.OriginalConversationID).toBe(payout!.id);
			expect(queriedCalls[0]?.ResultURL.split("?")[0]).toBe(
				`https://api.example.com/api/senly${SPLIT_MOBILE_MONEY_RESULT_PATH}`,
			);
			expect(queriedCalls[0]?.QueueTimeOutURL.split("?")[0]).toBe(
				`https://api.example.com/api/senly${SPLIT_MOBILE_MONEY_TIMEOUT_PATH}`,
			);
			const token = (call: number, key: "ResultURL" | "QueueTimeOutURL") =>
				new URL(queriedCalls[call]![key]).searchParams.get("t");
			expect(h.enqueuedJobs).toEqual([
				{
					name: SPLIT_JOB_RECONCILE_PAYOUT,
					payload: { splitPayoutId: payout!.id, attempt: 2 },
					options: { delay: 120_000, jobId: `split-reconcile-${payout!.id}-2` },
				},
			]);

			const queryTimeoutIgnored = await h.withFixedNow(() =>
				settleSplitPayoutCallback(
					h.ctx,
					{
						kind: "timeout",
						token: token(0, "QueueTimeOutURL"),
						body: {
							OriginatorConversationID: "tsq_orig_1",
							ConversationID: "tsq_conv_1",
						},
					},
					h.defaultOptions,
					{ transport: darajaTransport },
				),
			);
			expect(queryTimeoutIgnored).toEqual({ handled: false });
			expect((await findSplitPayoutById(h.adapter, payout!.id))?.status).toBe(
				"processing",
			);

			const reconciledSettled = await h.withFixedNow(() =>
				settleSplitPayoutCallback(
					h.ctx,
					{
						token: token(0, "ResultURL"),
						kind: "result",
						body: {
							Result: {
								ResultType: 0,
								ResultCode: 0,
								ResultDesc: "The service request is processed successfully.",
								OriginatorConversationID: "tsq_orig_1",
								ConversationID: "tsq_conv_1",
								TransactionID: "TSQ_TXN_1",
								ResultParameters: {
									ResultParameter: [
										{ Key: "TransactionStatus", Value: "Completed" },
										{ Key: "ReceiptNo", Value: "RKT_RECONCILED_1" },
										{ Key: "Amount", Value: 100 },
										{
											Key: "CreditPartyName",
											Value: "254712345678 - Test Recipient",
										},
										{
											Key: "FinalisedTime",
											Value: "20261210130500",
										},
									],
								},
							},
						},
					},
					h.defaultOptions,
					{ transport: darajaTransport },
				),
			);
			expect(reconciledSettled).toEqual({ handled: true });
			expect(await findSplitPayoutById(h.adapter, payout!.id)).toMatchObject({
				status: "succeeded",
				providerTransactionId: "RKT_RECONCILED_1",
			});

			h.enqueuedJobs.length = 0;
			await h.withFixedNow(() =>
				reconcileSplitPayoutStatusJob(
					h.ctx,
					{ splitPayoutId: payout!.id, attempt: 2 },
					h.defaultOptions,
					{ transport: darajaTransport },
				),
			);
			expect(queriedCalls).toHaveLength(1);
			expect(h.enqueuedJobs).toHaveLength(0);

			const pStuck = await h.withFixedNow(() =>
				initiateSplitPayout(
					h.ctx,
					{
						recipientId: recipient.id,
						currency: DEFAULT_CURRENCY,
						amount: 10_000,
					},
					h.defaultOptions,
				),
			);
			await h.withFixedNow(() =>
				dispatchSplitPayoutJob(
					h.ctx,
					{ splitPayoutId: pStuck!.id },
					h.defaultOptions,
					{ transport: darajaTransport },
				),
			);
			h.enqueuedJobs.length = 0;
			await h.withFixedNow(() =>
				reconcileSplitPayoutStatusJob(
					h.ctx,
					{ splitPayoutId: pStuck!.id, attempt: 3 },
					h.defaultOptions,
					{ transport: darajaTransport },
				),
			);
			expect(h.enqueuedJobs).toHaveLength(0);

			const cancelledCallback = await h.withFixedNow(() =>
				settleSplitPayoutCallback(
					h.ctx,
					{
						token: token(1, "ResultURL"),
						kind: "result",
						body: {
							Result: {
								ResultType: 0,
								ResultCode: 0,
								ResultDesc: "Processed",
								OriginatorConversationID: "tsq_orig_2",
								ConversationID: "tsq_conv_2",
								TransactionID: "TSQ_TXN_2",
								ResultParameters: {
									ResultParameter: [
										{ Key: "TransactionStatus", Value: "Cancelled" },
									],
								},
							},
						},
					},
					h.defaultOptions,
					{ transport: darajaTransport },
				),
			);
			expect(cancelledCallback).toEqual({ handled: true });
			expect(await findSplitPayoutById(h.adapter, pStuck!.id)).toMatchObject({
				status: "failed",
				failureCode: "Cancelled",
				retryable: true,
			});
		} finally {
			await fixture.close();
		}
	});

	it("19. schedules daily-limit retries at window opening, reschedules in retryAutomaticPayout, and caps retry chain depth at 5", async () => {
		const tStart = new Date("2026-12-10T10:00:00.000Z");
		const h = createHarness({ initialNow: tStart });
		const mock = createMockTransport();
		const dailyOptions = resolveSplitsOptions({
			dailyLimit: [{ currency: DEFAULT_CURRENCY, amount: 20_000 }],
		});
		const recipient = await createRecipient(h.adapter, {
			name: "Daily Limit Vendor",
			destination: { type: "mobile_money", phoneNumber: "0712345678" },
			mode: "instant",
		});
		await h.creditRecipient(recipient.id, 100_000);

		const prior = await createSplitPayoutRow(h.adapter, {
			recipientId: recipient.id,
			currency: DEFAULT_CURRENCY,
			grossAmount: 15_000,
			feeAmount: 0,
			netAmount: 15_000,
			status: "succeeded",
			idempotencyKey: "po:prior_daily",
			createdAt: tStart,
		});
		expect(prior.id).toMatch(/^sppo_/);

		const blockedAt = new Date("2026-12-10T12:00:00.000Z");
		h.setNow(blockedAt);
		const candidate = await h.withFixedNow(() =>
			initiateSplitPayout(
				h.ctx,
				{
					recipientId: recipient.id,
					currency: DEFAULT_CURRENCY,
					amount: 10_000,
				},
				h.defaultOptions,
			),
		);
		h.enqueuedJobs.length = 0;

		await h.withFixedNow(() =>
			dispatchSplitPayoutJob(
				h.ctx,
				{ splitPayoutId: candidate!.id },
				dailyOptions,
				{ transport: mock.transport },
			),
		);

		const expectedDelayMs = 22 * 60 * 60_000 + 1_000;
		expect(await findSplitPayoutById(h.adapter, candidate!.id)).toMatchObject({
			status: "failed",
			failureCode: "SPLIT_DAILY_LIMIT_EXCEEDED",
			retryable: true,
		});
		expect(h.enqueuedJobs).toEqual([
			{
				name: SPLIT_JOB_RETRY_AUTOMATIC_PAYOUT,
				payload: { splitPayoutId: candidate!.id },
				options: {
					delay: expectedDelayMs,
					jobId: `split-retry-${candidate!.id}`,
				},
			},
		]);

		h.enqueuedJobs.length = 0;
		await h.withFixedNow(() =>
			runAutomaticPayoutRetryJob(
				h.ctx,
				{ splitPayoutId: candidate!.id },
				dailyOptions,
			),
		);
		expect(h.enqueuedJobs).toEqual([
			{
				name: SPLIT_JOB_RETRY_AUTOMATIC_PAYOUT,
				payload: {
					splitPayoutId: candidate!.id,
					dailyLimitReschedules: 1,
				},
				options: {
					delay: expectedDelayMs,
					jobId: `split-retry-${candidate!.id}-dl-1`,
				},
			},
		]);

		const oversized = await h.withFixedNow(() =>
			initiateSplitPayout(
				h.ctx,
				{
					recipientId: recipient.id,
					currency: DEFAULT_CURRENCY,
					amount: 25_000,
				},
				h.defaultOptions,
			),
		);
		h.enqueuedJobs.length = 0;
		await h.withFixedNow(() =>
			dispatchSplitPayoutJob(
				h.ctx,
				{ splitPayoutId: oversized!.id },
				dailyOptions,
				{ transport: mock.transport },
			),
		);
		expect(await findSplitPayoutById(h.adapter, oversized!.id)).toMatchObject({
			status: "failed",
			failureCode: "SPLIT_DAILY_LIMIT_EXCEEDED",
			retryable: false,
		});
		expect(h.enqueuedJobs).toHaveLength(0);

		let parentId: string | null = null;
		for (let i = 0; i < 5; i += 1) {
			const row = await createSplitPayoutRow(h.adapter, {
				recipientId: recipient.id,
				currency: DEFAULT_CURRENCY,
				grossAmount: 5_000,
				feeAmount: 0,
				netAmount: 5_000,
				status: "failed",
				failureCode: "FLOAT",
				retryable: true,
				retriedFromId: parentId,
				idempotencyKey: `po:chain:${i}`,
				createdAt: new Date("2026-12-08T10:00:00.000Z"),
			});
			parentId = row.id;
		}
		const leafPending = await createSplitPayoutRow(h.adapter, {
			recipientId: recipient.id,
			currency: DEFAULT_CURRENCY,
			grossAmount: 5_000,
			feeAmount: 0,
			netAmount: 5_000,
			status: "pending",
			retriedFromId: parentId,
			idempotencyKey: "po:chain:5",
			createdAt: blockedAt,
		});
		await appendLedgerEntry(h.adapter, {
			recipientId: recipient.id,
			currency: DEFAULT_CURRENCY,
			kind: "payout_reserved",
			amount: -5_000,
			splitPayoutId: leafPending.id,
			idempotencyKey: `reserve:${leafPending.id}`,
			createdAt: blockedAt,
		});

		h.enqueuedJobs.length = 0;
		mock.setShortfall({
			available: { amount: 0, currency: Currency.KES },
			recordedAt: blockedAt.getTime(),
		});
		await h.withFixedNow(() =>
			dispatchSplitPayoutJob(
				h.ctx,
				{ splitPayoutId: leafPending.id },
				h.defaultOptions,
				{ transport: mock.transport },
			),
		);
		expect(await findSplitPayoutById(h.adapter, leafPending.id)).toMatchObject({
			status: "failed",
			retryable: true,
		});
		expect(h.enqueuedJobs).toHaveLength(0);
		await expect(
			h.withFixedNow(() =>
				retrySplitPayout(
					h.ctx,
					{ splitPayoutId: leafPending.id, automatic: true },
					h.defaultOptions,
				),
			),
		).rejects.toMatchObject({ code: "SPLIT_PAYOUT_NOT_RETRYABLE" });
	});

	it("20. separates invalid amounts, pre-send authentication failures, and mismatched acknowledgements", async () => {
		const request: SendSplitPayoutInput = {
			originatorConversationId: "sppo_test_1",
			phoneNumber: "+254712345678",
			currency: DEFAULT_CURRENCY,
			amount: 10_000,
			remarks: "Split payout",
			resultUrl: "https://merchant.example/result",
			timeoutUrl: "https://merchant.example/timeout",
		};
		for (const scenario of ["oauth", "wrong-reference"] as const) {
			const fixture = await darajaPayouts(createHarness(), scenario);
			const { transport, sentRequests } = fixture;
			try {
				for (const invalid of [{ currency: Currency.USD }, { amount: 101 }]) {
					const failure = await transport
						.sendPayout({ ...request, ...invalid })
						.catch(transport.classifySendFailure);
					expect(failure).toMatchObject({
						outcome: "rejected",
						retryable: false,
					});
				}
				expect(sentRequests).toHaveLength(0);
				const failure = await transport
					.sendPayout(request)
					.catch(transport.classifySendFailure);
				expect(failure).toMatchObject(
					scenario === "oauth"
						? { outcome: "rejected", retryable: true }
						: { outcome: "unknown", retryable: false },
				);
				expect(sentRequests).toHaveLength(scenario === "oauth" ? 0 : 1);
			} finally {
				await fixture.close();
			}
		}
	});

	it("21. rejects idempotency key mismatches across recipients/amounts sequentially and under concurrent savepoint collision with 409, and maps callback ZodError/USD to 400", async () => {
		const h = createHarness();
		const mock = createMockTransport();
		const rcptA = await createRecipient(h.adapter, {
			name: "Idem Vendor A",
			destination: { type: "mobile_money", phoneNumber: "0712345678" },
		});
		const rcptB = await createRecipient(h.adapter, {
			name: "Idem Vendor B",
			destination: { type: "mobile_money", phoneNumber: "0712345679" },
		});
		await h.creditRecipient(rcptA.id, 50_000);
		await h.creditRecipient(rcptB.id, 50_000);

		const created = await h.withFixedNow(() =>
			initiateSplitPayout(
				h.ctx,
				{
					recipientId: rcptA.id,
					currency: DEFAULT_CURRENCY,
					amount: 10_000,
					idempotencyKey: "idem_seq_1",
				},
				h.defaultOptions,
			),
		);
		expect(created?.id).toMatch(/^sppo_/);

		await expect(
			h.withFixedNow(() =>
				initiateSplitPayout(
					h.ctx,
					{
						recipientId: rcptB.id,
						currency: DEFAULT_CURRENCY,
						amount: 10_000,
						idempotencyKey: "idem_seq_1",
					},
					h.defaultOptions,
				),
			),
		).rejects.toMatchObject({
			errorCode: "SPLIT_IDEMPOTENCY_KEY_CONFLICT",
			statusCode: 409,
		});

		await expect(
			h.withFixedNow(() =>
				initiateSplitPayout(
					h.ctx,
					{
						recipientId: rcptA.id,
						currency: DEFAULT_CURRENCY,
						amount: 20_000,
						idempotencyKey: "idem_seq_1",
					},
					h.defaultOptions,
				),
			),
		).rejects.toMatchObject({
			errorCode: "SPLIT_IDEMPOTENCY_KEY_CONFLICT",
			statusCode: 409,
		});

		await expect(
			h.withFixedNow(() =>
				initiateSplitPayout(
					h.ctx,
					{
						recipientId: rcptA.id,
						currency: Currency.USD,
						amount: 10_000,
					},
					h.defaultOptions,
				),
			),
		).rejects.toMatchObject({
			errorCode: "VALIDATION_ERROR",
			statusCode: 400,
		});

		await expect(
			h.withFixedNow(() =>
				settleSplitPayoutCallback(
					h.ctx,
					{
						kind: "result",
						body: { invalid: true },
					},
					h.defaultOptions,
					{ transport: mock.transport },
				),
			),
		).rejects.toMatchObject({
			errorCode: "VALIDATION_ERROR",
			statusCode: 400,
		});

		let lookupChecks = 0;
		const bothChecked = Promise.withResolvers<void>();
		const baseTx = h.adapter.transaction.bind(h.adapter);
		h.adapter.transaction = async (cb) =>
			baseTx(async (txAdapter) => {
				const originalFindOne = txAdapter.findOne.bind(txAdapter);
				txAdapter.findOne = async (params) => {
					if (
						String(params.model) === "split_payouts" &&
						params.where?.some((w) => w.value === "idem_concurrent_cross")
					) {
						const found = await originalFindOne(params);
						if (!found) {
							lookupChecks += 1;
							if (lookupChecks === 2) {
								bothChecked.resolve();
							}
							await bothChecked.promise;
						}
						return found;
					}
					return originalFindOne(params);
				};
				return cb(txAdapter);
			});

		const [firstOutcome, secondOutcome] = await Promise.allSettled([
			h.withFixedNow(() =>
				initiateSplitPayout(
					h.ctx,
					{
						recipientId: rcptA.id,
						currency: DEFAULT_CURRENCY,
						amount: 10_000,
						idempotencyKey: "idem_concurrent_cross",
					},
					h.defaultOptions,
				),
			),
			h.withFixedNow(() =>
				initiateSplitPayout(
					h.ctx,
					{
						recipientId: rcptB.id,
						currency: DEFAULT_CURRENCY,
						amount: 10_000,
						idempotencyKey: "idem_concurrent_cross",
					},
					h.defaultOptions,
				),
			),
		]);

		expect([firstOutcome.status, secondOutcome.status].sort()).toEqual([
			"fulfilled",
			"rejected",
		]);
		const rejected =
			firstOutcome.status === "rejected" ? firstOutcome : secondOutcome;
		if (rejected.status === "rejected") {
			expect(rejected.reason).toBeInstanceOf(ApiError);
			expect(rejected.reason).toMatchObject({
				errorCode: "SPLIT_IDEMPOTENCY_KEY_CONFLICT",
				statusCode: 409,
			});
		}
	});

	it("22. re-enqueues dispatchPayout on idempotent replay while pending and skips once processing", async () => {
		const initialNow = new Date("2026-12-10T10:00:00.000Z");
		const h = createHarness({ initialNow });
		const mock = createMockTransport();
		const recipient = await createRecipient(h.adapter, {
			name: "Replay Requeue Seller",
			destination: { type: "mobile_money", phoneNumber: "0712345678" },
			mode: "manual",
		});
		await appendLedgerEntry(h.adapter, {
			recipientId: recipient.id,
			currency: DEFAULT_CURRENCY,
			kind: "allocation_credit",
			amount: 20_000,
			idempotencyKey: "alloc:requeue:1",
		});

		const first = await h.withFixedNow(() =>
			initiateSplitPayout(
				h.ctx,
				{
					recipientId: recipient.id,
					currency: DEFAULT_CURRENCY,
					amount: 10_000,
					idempotencyKey: "idem_lost_job_1",
				},
				h.defaultOptions,
			),
		);
		expect(first?.status).toBe("pending");
		expect(h.enqueuedJobs).toHaveLength(1);

		h.enqueuedJobs.length = 0;
		const replayedPending = await h.withFixedNow(() =>
			initiateSplitPayout(
				h.ctx,
				{
					recipientId: recipient.id,
					currency: DEFAULT_CURRENCY,
					amount: 10_000,
					idempotencyKey: "idem_lost_job_1",
				},
				h.defaultOptions,
			),
		);
		expect(replayedPending?.id).toBe(first?.id);
		expect(h.enqueuedJobs).toEqual([
			{
				name: SPLIT_JOB_DISPATCH_PAYOUT,
				payload: { splitPayoutId: first!.id, automatic: false },
				options: { jobId: `split-payout-${first!.id}` },
			},
		]);

		await h.withFixedNow(() =>
			dispatchSplitPayoutJob(
				h.ctx,
				{ splitPayoutId: first!.id },
				h.defaultOptions,
				{ transport: mock.transport },
			),
		);
		h.enqueuedJobs.length = 0;

		const replayedProcessing = await h.withFixedNow(() =>
			initiateSplitPayout(
				h.ctx,
				{
					recipientId: recipient.id,
					currency: DEFAULT_CURRENCY,
					amount: 10_000,
					idempotencyKey: "idem_lost_job_1",
				},
				h.defaultOptions,
			),
		);
		expect(replayedProcessing?.status).toBe("processing");
		expect(h.enqueuedJobs).toHaveLength(0);
	});

	it("23. sweeps stale pending and processing payouts, schedules recovery, and emits review_required past review age", async () => {
		const t0 = new Date("2026-12-10T10:00:00.000Z");
		const h = createHarness({ initialNow: t0 });
		const recipient = await createRecipient(h.adapter, {
			name: "Sweep Seller",
			destination: { type: "mobile_money", phoneNumber: "0712345678" },
			mode: "instant",
		});

		const stalePending = await createSplitPayoutRow(h.adapter, {
			recipientId: recipient.id,
			currency: DEFAULT_CURRENCY,
			grossAmount: 5_000,
			feeAmount: 0,
			netAmount: 5_000,
			status: "pending",
			idempotencyKey: "sweep:stale_pending",
			createdAt: new Date(t0.getTime() - 5 * 60_000),
		});
		const freshPending = await createSplitPayoutRow(h.adapter, {
			recipientId: recipient.id,
			currency: DEFAULT_CURRENCY,
			grossAmount: 5_000,
			feeAmount: 0,
			netAmount: 5_000,
			status: "pending",
			idempotencyKey: "sweep:fresh_pending",
			createdAt: new Date(t0.getTime() - 30_000),
		});
		const staleProcessing = await createSplitPayoutRow(h.adapter, {
			recipientId: recipient.id,
			currency: DEFAULT_CURRENCY,
			grossAmount: 6_000,
			feeAmount: 0,
			netAmount: 6_000,
			status: "processing",
			providerOriginatorConversationId: "orig_crash_mid_claim",
			idempotencyKey: "sweep:stale_processing",
			createdAt: new Date(t0.getTime() - 7 * 60_000),
		});
		const veryStaleProcessing = await createSplitPayoutRow(h.adapter, {
			recipientId: recipient.id,
			currency: DEFAULT_CURRENCY,
			grossAmount: 7_000,
			feeAmount: 0,
			netAmount: 7_000,
			status: "processing",
			providerOriginatorConversationId: "orig_very_stale",
			idempotencyKey: "sweep:very_stale_processing",
			createdAt: new Date(t0.getTime() - 20 * 60_000),
		});

		const result = await h.withFixedNow(() =>
			sweepStuckSplitPayouts(h.ctx, h.defaultOptions),
		);

		expect(result).toEqual({
			dispatchedPendingCount: 1,
			reconciledProcessingCount: 2,
			reviewAlertedCount: 1,
		});
		expect(h.enqueuedJobs).toContainEqual(
			expect.objectContaining({
				name: SPLIT_JOB_DISPATCH_PAYOUT,
				payload: expect.objectContaining({ splitPayoutId: stalePending.id }),
			}),
		);
		expect(h.enqueuedJobs).not.toContainEqual(
			expect.objectContaining({
				payload: expect.objectContaining({ splitPayoutId: freshPending.id }),
			}),
		);
		expect(h.enqueuedJobs).toContainEqual(
			expect.objectContaining({
				name: SPLIT_JOB_RECONCILE_PAYOUT,
				payload: { splitPayoutId: staleProcessing.id, attempt: 1 },
			}),
		);
		expect(h.enqueuedJobs).toContainEqual(
			expect.objectContaining({
				name: SPLIT_JOB_RECONCILE_PAYOUT,
				payload: { splitPayoutId: veryStaleProcessing.id, attempt: 1 },
			}),
		);
		expect(h.emittedEvents).toContainEqual(
			expect.objectContaining({
				name: "split.payout.review_required",
				data: expect.objectContaining({
					reason: "stale_processing",
					splitPayout: expect.objectContaining({ id: veryStaleProcessing.id }),
				}),
			}),
		);
	});

	it("24. emits split.payout.review_required when reconciliation exhausts 3 attempts or callback URL is missing", async () => {
		const initialNow = new Date("2026-12-10T10:00:00.000Z");
		const h = createHarness({ initialNow });
		const mock = createMockTransport();
		const recipient = await createRecipient(h.adapter, {
			name: "Exhaust Reconcile Seller",
			destination: { type: "mobile_money", phoneNumber: "0712345678" },
			mode: "manual",
		});

		const stuck = await createSplitPayoutRow(h.adapter, {
			recipientId: recipient.id,
			currency: DEFAULT_CURRENCY,
			grossAmount: 8_000,
			feeAmount: 0,
			netAmount: 8_000,
			status: "processing",
			providerOriginatorConversationId: "orig_exhaust_1",
			idempotencyKey: "exhaust:1",
			createdAt: initialNow,
		});

		let queryCalls = 0;
		const queryTransport: SplitPayoutTransport = {
			...mock.transport,
			queryPayoutStatus: async () => {
				queryCalls += 1;
			},
		};

		await h.withFixedNow(() =>
			reconcileSplitPayoutStatusJob(
				h.ctx,
				{ splitPayoutId: stuck.id, attempt: 3 },
				h.defaultOptions,
				{ transport: queryTransport },
			),
		);
		expect(queryCalls).toBe(1);
		expect(h.enqueuedJobs).toHaveLength(0);
		expect(h.emittedEvents).toContainEqual(
			expect.objectContaining({
				name: "split.payout.review_required",
				data: expect.objectContaining({
					reason: "reconciliation_exhausted",
					splitPayout: expect.objectContaining({ id: stuck.id }),
				}),
			}),
		);

		const hNoUrl = createHarness({ initialNow });
		hNoUrl.ctx.baseURL = "";
		const noUrlTransport: SplitPayoutTransport = {
			...queryTransport,
			resolveCallbackBaseUrl: () => undefined,
		};
		const recipientNoUrl = await createRecipient(hNoUrl.adapter, {
			name: "No URL Seller",
			destination: { type: "mobile_money", phoneNumber: "0712345678" },
			mode: "manual",
		});
		const stuckNoUrl = await createSplitPayoutRow(hNoUrl.adapter, {
			recipientId: recipientNoUrl.id,
			currency: DEFAULT_CURRENCY,
			grossAmount: 8_000,
			feeAmount: 0,
			netAmount: 8_000,
			status: "processing",
			providerOriginatorConversationId: "orig_no_url_1",
			idempotencyKey: "no_url:1",
			createdAt: initialNow,
		});
		await hNoUrl.withFixedNow(() =>
			reconcileSplitPayoutStatusJob(
				hNoUrl.ctx,
				{ splitPayoutId: stuckNoUrl.id, attempt: 1 },
				hNoUrl.defaultOptions,
				{ transport: noUrlTransport },
			),
		);
		expect(hNoUrl.emittedEvents).toContainEqual(
			expect.objectContaining({
				name: "split.payout.review_required",
				data: expect.objectContaining({
					reason: "callback_url_unavailable",
					splitPayout: expect.objectContaining({ id: stuckNoUrl.id }),
				}),
			}),
		);
	});

	it("25. supports operator reconcile and resolve endpoints, releases reserved funds on manual failure, and flags late provider success", async () => {
		const initialNow = new Date("2026-12-10T10:00:00.000Z");
		const h = createHarness({ initialNow });
		const mock = createMockTransport();
		const recipient = await createRecipient(h.adapter, {
			name: "Operator Resolve Seller",
			destination: { type: "mobile_money", phoneNumber: "0712345678" },
			mode: "manual",
		});
		await appendLedgerEntry(h.adapter, {
			recipientId: recipient.id,
			currency: DEFAULT_CURRENCY,
			kind: "allocation_credit",
			amount: 25_000,
			idempotencyKey: "alloc:resolve:1",
		});

		const pendingPayout = await h.withFixedNow(() =>
			initiateSplitPayout(
				h.ctx,
				{
					recipientId: recipient.id,
					currency: DEFAULT_CURRENCY,
					amount: 10_000,
					idempotencyKey: "resolve:pending:1",
				},
				h.defaultOptions,
			),
		);
		h.enqueuedJobs.length = 0;

		const reconciledPending = await h.withFixedNow(() =>
			reconcileSplitPayout(
				h.ctx,
				{ splitPayoutId: pendingPayout!.id },
				h.defaultOptions,
			),
		);
		expect(reconciledPending.action).toBe("dispatched");
		expect(h.enqueuedJobs).toHaveLength(1);
		expect(h.enqueuedJobs[0]?.name).toBe(SPLIT_JOB_DISPATCH_PAYOUT);

		await h.withFixedNow(() =>
			dispatchSplitPayoutJob(
				h.ctx,
				{ splitPayoutId: pendingPayout!.id },
				h.defaultOptions,
				{ transport: mock.transport },
			),
		);
		h.enqueuedJobs.length = 0;

		const reconciledProcessing = await h.withFixedNow(() =>
			reconcileSplitPayout(
				h.ctx,
				{ splitPayoutId: pendingPayout!.id },
				h.defaultOptions,
			),
		);
		expect(reconciledProcessing.action).toBe("reconcile_enqueued");
		expect(h.enqueuedJobs).toHaveLength(1);
		expect(h.enqueuedJobs[0]).toMatchObject({
			name: SPLIT_JOB_RECONCILE_PAYOUT,
			payload: {
				splitPayoutId: pendingPayout!.id,
				attempt: 1,
				batchId: expect.stringMatching(/^op-/),
			},
		});

		const failedResolved = await h.withFixedNow(() =>
			resolveSplitPayout(
				h.ctx,
				{
					splitPayoutId: pendingPayout!.id,
					outcome: "failed",
					failureCode: "CONFIRMED_UNSENT",
					retryable: true,
				},
				h.defaultOptions,
			),
		);
		expect(failedResolved).toMatchObject({
			id: pendingPayout!.id,
			status: "failed",
			failureCode: "CONFIRMED_UNSENT",
			retryable: true,
		});

		const entriesAfterFail = await findAllLedgerEntriesByRecipient(h.adapter, {
			recipientId: recipient.id,
			currency: DEFAULT_CURRENCY,
		});
		const balanceAfterFail = computeSplitBalance({
			recipientId: recipient.id,
			currency: DEFAULT_CURRENCY,
			entries: entriesAfterFail,
			payouts: [failedResolved],
			now: initialNow,
		});
		expect(balanceAfterFail.available).toBe(25_000);
		expect(balanceAfterFail.reserved).toBe(0);

		const settledReconcile = await h.withFixedNow(() =>
			reconcileSplitPayout(
				h.ctx,
				{ splitPayoutId: pendingPayout!.id },
				h.defaultOptions,
			),
		);
		expect(settledReconcile.action).toBe("already_settled");

		await expect(
			h.withFixedNow(() =>
				resolveSplitPayout(
					h.ctx,
					{ splitPayoutId: pendingPayout!.id, outcome: "succeeded" },
					h.defaultOptions,
				),
			),
		).rejects.toMatchObject({
			code: "SPLIT_PAYOUT_ALREADY_SETTLED",
			statusCode: 409,
		});

		const storedAfterFail = await findSplitPayoutById(
			h.adapter,
			pendingPayout!.id,
		);
		h.emittedEvents.length = 0;
		const lateCallback = await h.withFixedNow(() =>
			settleSplitPayoutCallback(
				h.ctx,
				{
					kind: "result",
					body: {
						originatorConversationId:
							storedAfterFail!.providerOriginatorConversationId!,
						conversationId: storedAfterFail!.providerConversationId!,
						success: true,
						providerCode: "0",
						providerMessage: "Success",
						transactionId: "RKT_LATE_CONFLICT",
						payment: {
							amount: 10_000,
							currency: Currency.KES,
							recipient: "+254712345678",
						},
						completedAt: Date.parse("2026-12-10T10:10:00.000Z"),
						retryable: false,
					},
				},
				h.defaultOptions,
				{ transport: mock.transport },
			),
		);
		expect(lateCallback).toEqual({ handled: false });
		expect(h.emittedEvents).toContainEqual(
			expect.objectContaining({
				name: "split.payout.review_required",
				data: expect.objectContaining({
					reason: "late_success_after_failure",
					splitPayout: expect.objectContaining({ id: pendingPayout!.id }),
				}),
			}),
		);

		const secondPayout = await h.withFixedNow(() =>
			initiateSplitPayout(
				h.ctx,
				{
					recipientId: recipient.id,
					currency: DEFAULT_CURRENCY,
					amount: 12_000,
					idempotencyKey: "resolve:succeed:1",
				},
				h.defaultOptions,
			),
		);
		const succeededResolved = await h.withFixedNow(() =>
			resolveSplitPayout(
				h.ctx,
				{
					splitPayoutId: secondPayout!.id,
					outcome: "succeeded",
					providerTransactionId: "RKT_MANUAL_OK",
				},
				h.defaultOptions,
			),
		);
		expect(succeededResolved).toMatchObject({
			id: secondPayout!.id,
			status: "succeeded",
			providerTransactionId: "RKT_MANUAL_OK",
		});

		const entriesAfterSuccess = await findAllLedgerEntriesByRecipient(
			h.adapter,
			{
				recipientId: recipient.id,
				currency: DEFAULT_CURRENCY,
			},
		);
		const balanceAfterSuccess = computeSplitBalance({
			recipientId: recipient.id,
			currency: DEFAULT_CURRENCY,
			entries: entriesAfterSuccess,
			payouts: [failedResolved, succeededResolved],
			now: initialNow,
		});
		expect(balanceAfterSuccess.available).toBe(13_000);
		expect(balanceAfterSuccess.reserved).toBe(0);
		expect(balanceAfterSuccess.paidTotal).toBe(12_000);
	});
});
