import { randomUUID } from "node:crypto";

import { ProviderRequestStatus } from "@senly/machines";
import type {
	PayoutInput,
	QueryInput,
	QueryResult,
	StartResult,
} from "@senly/provider";
import { Currency } from "@senly/shared";
import type { Mock } from "vitest";
import { vi } from "vitest";

import { createInternalAdapter } from "@/core/db/adapters/internal-adapter";
import type { JsonRecordValue } from "@/core/db/adapters/internal/adapter-types";
import { stripPrefix } from "@/core/db/utils";
import { preparePayout } from "@/core/payouts/provider";
import type {
	PaymentContext,
	PaymentRequestContext,
	PayoutRecord,
} from "@/core/types/context";
import type { SenlyOptions } from "@/core/types/init";
import type { InternalQueues } from "@/core/types/queues.interface";
import type { RedisClient } from "@/core/types/redis";
import { DEFAULT_VERSION } from "@/core/utils/version";

import { partialFake } from "./partial-fake";
import { payoutRegistry, payoutSecret } from "./payout-registry";
import type { TestDatabase } from "./pg-harness";
import { createTestDatabase } from "./pg-harness";

export type JsonObject = Record<string, JsonRecordValue>;

export const PAYOUT_AMOUNT = 50_000;

export const PAYOUT_PHONE = "254712345678";

export interface QueuedJob {
	name: string;
	data: unknown;
	opts: { jobId?: string; deduplication?: { id: string } } | undefined;
}

export type SeedStatus = "PENDING" | "PROCESSING" | "FAILED" | "CANCELED";

export interface SeedPayoutOptions {
	status?: SeedStatus;
	sendStatus?: ProviderRequestStatus;
	amount?: number;
	description?: string;
	providerMetadata?: JsonObject | null;
	conversationId?: string | null;
	lastError?: JsonObject | null;
	minutesSinceUpdate?: number;
	testClock?: boolean;
	originatorConversationId?: string;
}

export interface PayoutHarness {
	kit: TestDatabase;
	context: PaymentContext;
	queues: InternalQueues;
	jobs: QueuedJob[];
	redisStore: Map<string, unknown>;
	logged: { warn: unknown[]; error: unknown[] };
	send: Mock<(request: PayoutInput) => Promise<StartResult>>;
	query: Mock<(request: QueryInput) => Promise<QueryResult>>;
	setFee: (
		fee: NonNullable<SenlyOptions["payouts"]>["fee"] | undefined,
	) => void;
	resetState: () => Promise<void>;
	failQueueAdd: (predicate: ((name: string) => boolean) | null) => void;
	seedPayout: (options?: SeedPayoutOptions) => Promise<PayoutRecord>;
	reload: (payoutId: string) => Promise<PayoutRecord>;
	eventTypes: (payoutId: string) => Promise<string[]>;
	reviewEvents: (payoutId: string) => Promise<Array<{ data: JsonObject }>>;
	ledgerRows: (sourceId: string) => Promise<
		Array<{
			account: string;
			direction: string;
			amount: number;
			source_type: string;
		}>
	>;
	providerEventStatuses: (eventId: string) => Promise<string[]>;
	teardown: () => Promise<void>;
}

export const createPayoutHarness = async (): Promise<PayoutHarness> => {
	const kit = await createTestDatabase();
	const send = vi.fn<PayoutHarness["send"]>();
	const query = vi.fn<PayoutHarness["query"]>();
	const paymentRegistry = await payoutRegistry({
		send,
		query,
		async balance() {
			return { type: "started", providerReference: "balances" };
		},
	});
	kit.internalAdapter = createInternalAdapter(kit.adapter, {
		paymentRegistry: () => paymentRegistry,
		instanceSecret: payoutSecret,
	});
	const jobs: QueuedJob[] = [];
	const redisStore = new Map<string, unknown>();
	const logged: PayoutHarness["logged"] = { warn: [], error: [] };
	let failAdd: ((name: string) => boolean) | null = null;
	const redis = partialFake<RedisClient>({
		get: async <T>(key: string) => {
			// SAFETY: callers read back the same value type stored at this test key.
			return (redisStore.get(key) ?? null) as T | null;
		},
		set: async <T>(key: string, value: T) => {
			redisStore.set(key, value);
		},
	});
	const options: SenlyOptions = {
		...partialFake<SenlyOptions>({ version: "2026-11-26" }),
		redis,
	};

	const queues: InternalQueues = {
		...partialFake<InternalQueues>({}),
		payment: partialFake<InternalQueues["payment"]>({
			add: async <T>(name: string, data: T, opts?: QueuedJob["opts"]) => {
				if (failAdd?.(name)) throw new Error(`queue refused ${name}`);
				jobs.push({ name, data, opts });
				return { id: opts?.jobId ?? opts?.deduplication?.id ?? name };
			},
			getJobState: async () => "unknown",
			remove: async () => 1,
		}),
		webhook: partialFake<InternalQueues["webhook"]>({
			add: async () => ({ id: "webhook-job" }),
		}),
	};

	const context: PaymentRequestContext = {
		...partialFake<PaymentRequestContext>({
			runtimeEvents: { emit: <T>(value: T) => value },
		}),
		options,
		version: "2026-11-26",
		appName: "test",
		baseURL: "https://merchant.example.com",
		tunnelURL: "",
		adapter: kit.adapter,
		internalAdapter: kit.internalAdapter,
		internalQueues: queues,
		paymentRegistry,
		secret: payoutSecret,
		requestId: "payout-test",
		plugins: [],
		pluginEvents: {},
		logger: partialFake<PaymentContext["logger"]>({
			info: () => {},
			warn: (...args) => {
				logged.warn.push(args);
			},
			error: (...args) => {
				logged.error.push(args);
			},
		}),
	};

	const resetState = async () => {
		await kit.reset();
		jobs.length = 0;
		redisStore.clear();
		logged.warn.length = 0;
		logged.error.length = 0;
		failAdd = null;
		delete options.payouts;
		send
			.mockReset()
			.mockResolvedValue({ type: "started", providerReference: "remote" });
		query.mockReset().mockResolvedValue({ status: "pending" });
	};
	let seeded = 0;
	const seedPayout = async (seed: SeedPayoutOptions = {}) => {
		seeded += 1;
		const status = seed.status ?? "PROCESSING";
		const customer = await kit.internalAdapter.createCustomer({
			email: `payout-${randomUUID()}@example.com`,
			first_name: "Akinyi",
			phone_number: `+2547002${String(seeded).padStart(5, "0")}`,
		});
		const payoutInput: Parameters<typeof kit.internalAdapter.createPayout>[0] =
			{
				...(await preparePayout(
					context,
					seed.amount ?? PAYOUT_AMOUNT,
					Currency.KES,
					PAYOUT_PHONE,
					customer.id,
					false,
					false,
				)),
				customer_id: customer.id,
				amount: seed.amount ?? PAYOUT_AMOUNT,
				currency: Currency.KES,
				recipient_identifier: PAYOUT_PHONE,
			};
		if (seed.description) payoutInput.description = seed.description;
		const created = await kit.internalAdapter.createPayout(payoutInput);
		let testClockId: string | null = null;
		if (seed.testClock) {
			const clock = await kit.internalAdapter.createTestClock({
				name: `clock-${randomUUID()}`,
				frozen_time: new Date("2030-01-01T00:00:00.000Z"),
			});
			testClockId = stripPrefix(clock.id);
		}
		const now = new Date();
		await kit.pool.query(
			`update payouts set status = $2::payout_status,
			   provider_metadata = provider_metadata || coalesce($3::jsonb,'{}'::jsonb),
send_status=$10::provider_request_status,
			   conversation_id = $4,
			   last_error = $5::jsonb,
			   failed_at = $6,
			   canceled_at = $7,
			   test_clock_id = $8,
			   updated_at = now() - make_interval(mins => $9)
			 where id = $1`,
			[
				stripPrefix(created.id),
				status,
				seed.providerMetadata === undefined || seed.providerMetadata === null
					? null
					: JSON.stringify(seed.providerMetadata),
				seed.conversationId ?? null,
				seed.lastError ? JSON.stringify(seed.lastError) : null,
				status === "FAILED" ? now : null,
				status === "CANCELED" ? now : null,
				testClockId,
				seed.minutesSinceUpdate ?? 0,
				seed.sendStatus ?? ProviderRequestStatus.ANSWERED,
			],
		);
		return reload(created.id);
	};

	const reload = async (payoutId: string) => {
		const payout = await kit.internalAdapter.findPayoutById(payoutId);
		if (!payout) throw new Error(`Payout ${payoutId} not found`);
		return payout;
	};

	const idForms = (payoutId: string) => [payoutId, stripPrefix(payoutId)];
	const eventTypes = async (payoutId: string) => {
		const { rows } = await kit.pool.query<{ type: string }>(
			`select type from events
			 where object_type = 'payout' and object_id = any($1)
			 order by created_at, id`,
			[idForms(payoutId)],
		);
		return rows.map((row) => row.type);
	};

	const reviewEvents = async (payoutId: string) => {
		const { rows } = await kit.pool.query<{ data: JsonObject }>(
			`select data from events
			 where type = 'payout.review_required' and object_id = any($1)`,
			[idForms(payoutId)],
		);
		return rows;
	};

	const ledgerRows = async (sourceId: string) => {
		const { rows } = await kit.pool.query<{
			account: string;
			direction: string;
			amount: string;
			source_type: string;
		}>(
			`select account, direction, amount::text as amount, source_type
			 from ledger_entries where source_id = any($1)`,
			[idForms(sourceId)],
		);
		return rows
			.map((row) => ({ ...row, amount: Number(row.amount) }))
			.sort((a, b) => {
				const left = `${a.source_type}\u0000${a.direction}\u0000${a.account}`;
				const right = `${b.source_type}\u0000${b.direction}\u0000${b.account}`;
				return left < right ? -1 : left > right ? 1 : 0;
			});
	};

	const providerEventStatuses = async (eventId: string) => {
		const { rows } = await kit.pool.query<{ status: string }>(
			"select status from provider_event_records where event_id = $1",
			[eventId],
		);
		return rows.map((row) => row.status);
	};

	return {
		kit,
		context,
		queues,
		jobs,
		redisStore,
		logged,
		send,
		query,
		setFee: (fee) => {
			if (fee) options.payouts = { fee };
			else delete options.payouts;
		},
		resetState,
		failQueueAdd: (predicate) => {
			failAdd = predicate;
		},
		seedPayout,
		reload,

		eventTypes,
		reviewEvents,
		ledgerRows,
		providerEventStatuses,
		teardown: async () => {
			await context.paymentRegistry.configured?.shutdown();
			return kit.teardown();
		},
	};
};

export const API_VERSION = DEFAULT_VERSION;

export const settledLegs = (amount: number) => [
	{
		account: "PROVIDER_PAYOUT_FLOAT",
		direction: "CREDIT",
		amount,
		source_type: "payout",
	},
	{
		account: "PAYOUTS_PAYABLE",
		direction: "DEBIT",
		amount,
		source_type: "payout",
	},
];

export const feeLegs = (amount: number) => [
	{
		account: "PROVIDER_PAYOUT_FLOAT",
		direction: "CREDIT",
		amount,
		source_type: "payout_fee",
	},
	{
		account: "PROVIDER_FEES",
		direction: "DEBIT",
		amount,
		source_type: "payout_fee",
	},
];
