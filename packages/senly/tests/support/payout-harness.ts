import { randomUUID } from "node:crypto";

import {
	ApiError,
	MPESA_ERROR_SOURCE,
	providerPaymentError,
} from "@senly/errors";
import { Currency, PaymentProviders } from "@senly/shared";
import type { Mock } from "vitest";
import { vi } from "vitest";

import {
	createProviderCircuitBreakers,
	type ProviderCircuitBreakers,
} from "@/core/circuit-breaker";
import { stripPrefix } from "@/core/db/utils";
import { ProviderRegistry } from "@/core/payments/provider-registry";
import type { DarajaAdapter } from "@/core/providers/daraja";
import { DARAJA_PROVIDER_ACCOUNT_ID } from "@/core/providers/daraja/idempotency";
import type {
	B2CPaymentRequest,
	B2CPaymentResponse,
	DarajaClient,
} from "@/core/providers/daraja/types";
import type { DarajaAdapterResolver } from "@/core/queue/workers/worker";
import type { PaymentContext, PayoutRecord } from "@/core/types/context";
import type {
	InternalQueues,
	PayoutResultJobData,
} from "@/core/types/queues.interface";
import { DEFAULT_VERSION } from "@/core/utils/version";
import { createTestPaymentRegistry } from "@/test-support/payment-registry";

import {
	createFakeDarajaClient,
	createTestDarajaAdapter,
	darajaBreaker,
} from "./daraja";
import type { TestDatabase } from "./pg-harness";
import { createTestDatabase } from "./pg-harness";

export const PAYOUT_AMOUNT = 50_000;

export const PAYOUT_PHONE = "+254712345678";

export interface QueuedJob {
	name: string;
	data: unknown;
	opts: { jobId?: string; deduplication?: { id: string } } | undefined;
}

export type SeedStatus = "PENDING" | "PROCESSING" | "FAILED" | "CANCELED";

export interface SeedPayoutOptions {
	status?: SeedStatus;
	amount?: number;
	description?: string;
	providerMetadata?: Record<string, unknown> | null;
	conversationId?: string | null;
	lastError?: Record<string, unknown> | null;
	minutesSinceUpdate?: number;
	testClock?: boolean;
	originatorConversationId?: string;
}

export const ack = (
	request: Pick<B2CPaymentRequest, "originator_conversation_id">,
): B2CPaymentResponse => ({
	OriginatorConversationID: request.originator_conversation_id,
	ConversationID: `AG_${randomUUID()}`,
	ResponseCode: "0",
	ResponseDescription: "Accept the service request successfully.",
});

export const b2cRefusal = (resultCode: string) => {
	const refusal = providerPaymentError(
		"payout",
		resultCode,
		new Date(),
		MPESA_ERROR_SOURCE,
	).error;
	return new ApiError(refusal.message, refusal.code, 502, {
		type: refusal.type,
		action: refusal.action,
		url: refusal.url,
		provider_code: refusal.provider_code,
	});
};

export const breakerRefusal = () =>
	Object.assign(new Error("Breaker is open"), { code: "EOPENBREAKER" });

export interface PayoutHarness {
	kit: TestDatabase;
	context: PaymentContext;
	breakers: ProviderCircuitBreakers;
	darajaAdapter: DarajaAdapter;
	darajaAdapterFor: DarajaAdapterResolver;
	queues: InternalQueues;
	jobs: QueuedJob[];
	redisStore: Map<string, unknown>;
	logged: { warn: unknown[]; error: unknown[] };
	client: {
		b2cPayment: Mock<DarajaClient["b2cPayment"]>;
		transactionStatusQuery: Mock<DarajaClient["transactionStatusQuery"]>;
	};
	darajaClientFor: (testClockId: string | null) => DarajaClient;
	setFee: (fee: ((amount: number) => number) | undefined) => void;
	resetState: () => Promise<void>;
	failQueueAdd: (predicate: ((name: string) => boolean) | null) => void;
	seedPayout: (options?: SeedPayoutOptions) => Promise<PayoutRecord>;
	reload: (payoutId: string) => Promise<PayoutRecord>;
	resultJob: (
		payout: Pick<PayoutRecord, "id" | "amount">,
		overrides?: Partial<PayoutResultJobData>,
	) => PayoutResultJobData;
	eventTypes: (payoutId: string) => Promise<string[]>;
	reviewEvents: (
		payoutId: string,
	) => Promise<Array<{ data: Record<string, unknown> }>>;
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

const defaultTransactionStatusQuery = async () => ({
	OriginatorConversationID: `q_${randomUUID()}`,
	ConversationID: `AG_${randomUUID()}`,
	ResponseCode: "0",
	ResponseDescription: "Accept the service request successfully.",
});

export const createPayoutHarness = async (): Promise<PayoutHarness> => {
	const kit = await createTestDatabase();
	const jobs: QueuedJob[] = [];
	const redisStore = new Map<string, unknown>();
	const logged = { warn: [] as unknown[], error: [] as unknown[] };
	let failAdd: ((name: string) => boolean) | null = null;
	const options: Record<string, unknown> = {
		version: "2026-08-27",
		redis: {
			get: async (key: string) => redisStore.get(key) ?? null,
			set: async (key: string, value: unknown) => {
				redisStore.set(key, value);
				return "OK";
			},
		},
	};

	const queues = {
		payment: {
			add: async (name: string, data: unknown, opts: QueuedJob["opts"]) => {
				if (failAdd?.(name)) throw new Error(`queue refused ${name}`);
				jobs.push({ name, data, opts });
				return { id: opts?.jobId ?? opts?.deduplication?.id ?? name };
			},
			getJobState: async () => "unknown",
			remove: async () => 1,
		},
		webhook: { add: async () => ({ id: "webhook-job" }) },
	} as unknown as InternalQueues;

	const context = {
		options,
		version: "2026-08-27",
		appName: "test",
		baseURL: "https://merchant.example.com",
		tunnelURL: "",
		adapter: kit.adapter,
		internalAdapter: kit.internalAdapter,
		internalQueues: queues,
		paymentRegistry: createTestPaymentRegistry(),
		runtimeEvents: { emit: <T>(value: T) => value },
		requestId: "payout-test",
		plugins: [],
		pluginEvents: {},
		logger: {
			debug: () => {},
			info: () => {},
			warn: (...args: unknown[]) => {
				logged.warn.push(args);
			},
			error: (...args: unknown[]) => {
				logged.error.push(args);
			},
		},
	} as unknown as PaymentContext;

	const client = {
		b2cPayment: vi.fn<DarajaClient["b2cPayment"]>(),
		transactionStatusQuery: vi.fn<DarajaClient["transactionStatusQuery"]>(),
	};
	const fakeClient = createFakeDarajaClient(client);
	const darajaAdapter = createTestDarajaAdapter(fakeClient);
	const breakers = createProviderCircuitBreakers(
		new ProviderRegistry(null, {
			settings: { breaker: { volumeThreshold: Number.MAX_SAFE_INTEGER } },
		}).register(darajaAdapter),
	);

	const resetState = async () => {
		await kit.reset();
		jobs.length = 0;
		redisStore.clear();
		logged.warn.length = 0;
		logged.error.length = 0;
		failAdd = null;
		darajaBreaker(breakers).close();
		delete options.payouts;
		client.b2cPayment.mockReset();
		client.b2cPayment.mockImplementation(async (request) => ack(request));
		client.transactionStatusQuery.mockReset();
		client.transactionStatusQuery.mockImplementation(
			defaultTransactionStatusQuery,
		);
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
		const created = await kit.internalAdapter.createPayout({
			customer_id: customer.id,
			amount: seed.amount ?? PAYOUT_AMOUNT,
			currency: Currency.KES,
			recipient_identifier: PAYOUT_PHONE,
			originator_conversation_id:
				seed.originatorConversationId ?? `oc-${randomUUID()}`,
			...(seed.description ? { description: seed.description } : {}),
		});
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
			   provider_metadata = $3::jsonb,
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
			],
		);
		return reload(created.id);
	};

	const reload = async (payoutId: string) => {
		const payout = await kit.internalAdapter.findPayoutById(payoutId);
		if (!payout) throw new Error(`Payout ${payoutId} not found`);
		return payout;
	};

	const resultJob = (
		payout: Pick<PayoutRecord, "id" | "amount">,
		overrides: Partial<PayoutResultJobData> = {},
	): PayoutResultJobData => ({
		payout_id: payout.id,
		provider: PaymentProviders.DARAJA,
		provider_account_id: DARAJA_PROVIDER_ACCOUNT_ID,
		provider_event_id: `evt_${randomUUID()}`,
		provider_event_payload_hash: `hash_${randomUUID()}`,
		source: "result",
		result_code: 0,
		result_description: "The service request is processed successfully.",
		provider_transaction_id: `QGR${randomUUID().slice(0, 8).toUpperCase()}`,
		paid_amount: payout.amount,
		receiver_party_public_name: "254712345678 - AKINYI OTIENO",
		...overrides,
	});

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
		const { rows } = await kit.pool.query<{ data: Record<string, unknown> }>(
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
		breakers,
		darajaAdapter,
		darajaAdapterFor: () => darajaAdapter,
		queues,
		jobs,
		redisStore,
		logged,
		client,
		darajaClientFor: () => fakeClient,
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
		resultJob,
		eventTypes,
		reviewEvents,
		ledgerRows,
		providerEventStatuses,
		teardown: () => {
			breakers.providers.shutdown();
			breakers.webhook.shutdown();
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
