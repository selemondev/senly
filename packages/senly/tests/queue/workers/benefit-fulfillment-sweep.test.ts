// The stubbed adapter leaves the real SQL and cross-connection CAS races uncovered here.

import { BenefitFulfillmentStatus } from "@senly/shared";
import { describe, expect, it } from "vitest";

import { handleBenefitFulfillmentSweep } from "@/core/queue/workers/worker";
import type { PaymentContext } from "@/core/types/context";
import type { DBAdapter } from "@/core/types/db/adapter";
import type { InternalQueues } from "@/core/types/queues.interface";
import type { ApiVersion } from "@/core/utils/version";

const GRANT_ID = "bgr_0001";
const BENEFIT_ID = "ben_discord_0001";
const CUSTOMER_ID = "cus_0001";
const SUBSCRIPTION_ID = "sub_0001";

// created_at is unix SECONDS. "Recent" is within the sweep's 30-day give-up
// window (so it re-drives); "old" is past it (so it terminal-fails by age).
const RECENT_SECONDS = Math.floor(Date.now() / 1000) - 3600;
const OLD_SECONDS = Math.floor(Date.now() / 1000) - 40 * 24 * 60 * 60;

type FulfillmentRow = {
	id: string;
	object: "benefit_fulfillment";
	benefit_grant_id: string;
	provider: string;
	status: BenefitFulfillmentStatus;
	external_ref: string | null;
	attempts: number;
	last_error: string | null;
	delivered_at: number | null;
	metadata: Record<string, unknown> | null;
	created_at: number;
	updated_at: number;
};

const makeFulfillment = (
	overrides: Partial<FulfillmentRow> = {},
): FulfillmentRow => ({
	id: "bfl_0001",
	object: "benefit_fulfillment",
	benefit_grant_id: GRANT_ID,
	provider: "DISCORD",
	status: BenefitFulfillmentStatus.PENDING,
	external_ref: null,
	attempts: 0,
	last_error: null,
	delivered_at: null,
	metadata: null,
	created_at: RECENT_SECONDS,
	updated_at: RECENT_SECONDS,
	...overrides,
});

const buildInternalAdapter = (
	fulfillments: FulfillmentRow[],
	spies: {
		casCalls: Array<{ id: string; current: string[]; patch: unknown }>;
		createdEvents: Array<{ type: string; object_id?: string }>;
	},
	overrides: Partial<PaymentContext["internalAdapter"]> = {},
) =>
	({
		findStalePendingBenefitFulfillments: async () => fulfillments,
		findStaleRetriableFailedBenefitFulfillments: async () => [],
		findBenefitGrantById: async (id: string) =>
			id === GRANT_ID
				? {
						id: GRANT_ID,
						benefit_id: BENEFIT_ID,
						customer_id: CUSTOMER_ID,
						subscription_id: SUBSCRIPTION_ID,
						status: "GRANTED",
					}
				: null,
		findBenefitById: async (id: string) =>
			id === BENEFIT_ID
				? {
						id: BENEFIT_ID,
						type: "DISCORD",
						name: "Server access",
						slug: "srv",
					}
				: null,
		updateBenefitFulfillmentStatusIfCurrent: async (
			id: string,
			current: string[],
			patch: unknown,
		) => {
			spies.casCalls.push({ id, current, patch });
			const row = fulfillments.find((f) => f.id === id);
			if (!row) return null;
			return {
				...row,
				...(patch as Record<string, unknown>),
			};
		},
		createEvent: async (event: { type: string; object_id?: string }) => {
			spies.createdEvents.push({
				type: event.type,
				object_id: event.object_id,
			});
			return { id: "evt_0001", type: event.type };
		},
		bumpCustomerStateVersion: async () => 1,
		...overrides,
	}) as unknown as PaymentContext["internalAdapter"];

const buildContext = (
	internalAdapter: PaymentContext["internalAdapter"],
	hookCalls: unknown[],
) =>
	({
		options: { version: "2026-08-27" },
		version: "2026-08-27",
		appName: "Test",
		baseURL: "https://merchant.example.com",
		tunnelURL: undefined,
		internalAdapter,
		runtimeEvents: { emit: (e: unknown) => e },
		logger: { error: () => {}, warn: () => {}, info: () => {} },
		plugins: [
			{
				id: "discord",
				plugin: {
					hooks: {
						onBenefitGranted: async (event: unknown) => {
							hookCalls.push(event);
						},
					},
				},
				pluginContext: {},
			},
		],
	}) as unknown as PaymentContext;

const noopQueues = {} as unknown as InternalQueues;
const noopAdapter = {
	transaction: <R>(fn: (trx: unknown) => Promise<R>) => fn({}),
} as unknown as DBAdapter;
const API_VERSION = "2026-08-27" as ApiVersion;

describe("handleBenefitFulfillmentSweep", () => {
	it("re-drives a stuck fulfillment under the attempt cap via onBenefitGranted", async () => {
		const spies = {
			casCalls: [] as Array<{ id: string; current: string[]; patch: unknown }>,
			createdEvents: [] as Array<{ type: string; object_id?: string }>,
		};
		const hookCalls: unknown[] = [];
		const adapter = buildInternalAdapter(
			[makeFulfillment({ attempts: 3 })],
			spies,
		);
		const context = buildContext(adapter, hookCalls);

		const result = await handleBenefitFulfillmentSweep(
			context,
			adapter,
			noopQueues,
			noopAdapter,
			API_VERSION,
		);

		expect(result).toEqual({ scanned: 1, redriven: 1, failed: 0, retried: 0 });
		expect(hookCalls).toEqual([
			{
				benefitGrantId: GRANT_ID,
				benefitId: BENEFIT_ID,
				customerId: CUSTOMER_ID,
				benefitType: "DISCORD",
				subscriptionId: SUBSCRIPTION_ID,
			},
		]);
		expect(spies.casCalls).toHaveLength(0);
		expect(spies.createdEvents).toHaveLength(0);
	});

	it("terminal-fails a fulfillment at the attempt cap and emits benefit_fulfillment.failed and customer.state_changed", async () => {
		const spies = {
			casCalls: [] as Array<{ id: string; current: string[]; patch: unknown }>,
			createdEvents: [] as Array<{ type: string; object_id?: string }>,
		};
		const hookCalls: unknown[] = [];
		const adapter = buildInternalAdapter(
			[makeFulfillment({ attempts: 10 })],
			spies,
		);
		const context = buildContext(adapter, hookCalls);

		const result = await handleBenefitFulfillmentSweep(
			context,
			adapter,
			noopQueues,
			noopAdapter,
			API_VERSION,
		);

		expect(result).toEqual({ scanned: 1, redriven: 0, failed: 1, retried: 0 });
		expect(spies.casCalls).toHaveLength(1);
		expect(spies.casCalls[0]?.current).toEqual([
			BenefitFulfillmentStatus.PENDING,
		]);
		expect(spies.casCalls[0]?.patch).toMatchObject({
			status: BenefitFulfillmentStatus.FAILED,
			last_error: "exceeded max delivery attempts",
		});
		expect(spies.createdEvents).toEqual([
			{ type: "customer.state_changed", object_id: CUSTOMER_ID },
			{ type: "benefit_fulfillment.failed", object_id: "bfl_0001" },
		]);
		expect(hookCalls).toHaveLength(0);
	});

	it("terminal-fails a fulfillment that has been PENDING past the age cap (attempts never accumulated)", async () => {
		const spies = {
			casCalls: [] as Array<{ id: string; current: string[]; patch: unknown }>,
			createdEvents: [] as Array<{ type: string; object_id?: string }>,
		};
		const hookCalls: unknown[] = [];
		// attempts stays low (the never-connected case never increments it), but the
		// row has been PENDING > 30 days — age is the reliable give-up signal.
		const adapter = buildInternalAdapter(
			[makeFulfillment({ attempts: 0, created_at: OLD_SECONDS })],
			spies,
		);
		const context = buildContext(adapter, hookCalls);

		const result = await handleBenefitFulfillmentSweep(
			context,
			adapter,
			noopQueues,
			noopAdapter,
			API_VERSION,
		);

		expect(result).toEqual({ scanned: 1, redriven: 0, failed: 1, retried: 0 });
		expect(spies.casCalls[0]?.patch).toMatchObject({
			status: BenefitFulfillmentStatus.FAILED,
			last_error: "delivery never completed (pending too long)",
		});
		expect(hookCalls).toHaveLength(0);
	});

	it("retries a FAILED fulfillment under the attempt cap: resets to PENDING and re-drives", async () => {
		const spies = {
			casCalls: [] as Array<{ id: string; current: string[]; patch: unknown }>,
			createdEvents: [] as Array<{ type: string; object_id?: string }>,
		};
		const hookCalls: unknown[] = [];
		// A hard-failed row still under budget (attempts < 10). This is the recovery
		// route for no-reconnect integrations (Slack). No PENDING rows this run.
		const failedRow = makeFulfillment({
			status: BenefitFulfillmentStatus.FAILED,
			attempts: 2,
			last_error: "customer has no email",
		});
		const adapter = buildInternalAdapter([failedRow], spies, {
			findStalePendingBenefitFulfillments:
				(async () => []) as unknown as PaymentContext["internalAdapter"]["findStalePendingBenefitFulfillments"],
			findStaleRetriableFailedBenefitFulfillments: (async () => [
				failedRow,
			]) as unknown as PaymentContext["internalAdapter"]["findStaleRetriableFailedBenefitFulfillments"],
		});
		const context = buildContext(adapter, hookCalls);

		const result = await handleBenefitFulfillmentSweep(
			context,
			adapter,
			noopQueues,
			noopAdapter,
			API_VERSION,
		);

		expect(result).toEqual({ scanned: 1, redriven: 0, failed: 0, retried: 1 });
		// Reset FAILED -> PENDING (the machine's RETRY) so the normal flow re-applies.
		expect(spies.casCalls[0]?.current).toEqual([
			BenefitFulfillmentStatus.FAILED,
		]);
		expect(spies.casCalls[0]?.patch).toMatchObject({
			status: BenefitFulfillmentStatus.PENDING,
			last_error: null,
		});
		expect(hookCalls).toHaveLength(1);
		expect(spies.createdEvents).toEqual([
			{ type: "customer.state_changed", object_id: CUSTOMER_ID },
		]);
	});

	it("isolates a per-row failure so the rest of the batch still processes", async () => {
		const spies = {
			casCalls: [] as Array<{ id: string; current: string[]; patch: unknown }>,
			createdEvents: [] as Array<{ type: string; object_id?: string }>,
		};
		const hookCalls: unknown[] = [];
		const rows = [
			makeFulfillment({ id: "bfl_boom", attempts: 1 }),
			makeFulfillment({ id: "bfl_ok", attempts: 1 }),
		];
		// The FIRST grant lookup throws; the second resolves normally, proving one
		// row's failure does not abort the batch.
		let calls = 0;
		const adapter = buildInternalAdapter(rows, spies, {
			findBenefitGrantById: (async () => {
				calls += 1;
				if (calls === 1) throw new Error("boom");
				return {
					id: GRANT_ID,
					benefit_id: BENEFIT_ID,
					customer_id: CUSTOMER_ID,
					subscription_id: SUBSCRIPTION_ID,
					status: "GRANTED",
				};
			}) as unknown as PaymentContext["internalAdapter"]["findBenefitGrantById"],
		});
		const context = buildContext(adapter, hookCalls);

		const result = await handleBenefitFulfillmentSweep(
			context,
			adapter,
			noopQueues,
			noopAdapter,
			API_VERSION,
		);

		expect(result).toEqual({ scanned: 2, redriven: 1, failed: 0, retried: 0 });
		expect(hookCalls).toHaveLength(1);
	});

	it("terminal-fails a PENDING fulfillment whose grant was revoked without re-driving it", async () => {
		const spies = {
			casCalls: [] as Array<{ id: string; current: string[]; patch: unknown }>,
			createdEvents: [] as Array<{ type: string; object_id?: string }>,
		};
		const hookCalls: unknown[] = [];
		const adapter = buildInternalAdapter(
			[makeFulfillment({ attempts: 1 })],
			spies,
			{
				findBenefitGrantById: (async () => ({
					id: GRANT_ID,
					benefit_id: BENEFIT_ID,
					customer_id: CUSTOMER_ID,
					subscription_id: SUBSCRIPTION_ID,
					status: "REVOKED",
				})) as unknown as PaymentContext["internalAdapter"]["findBenefitGrantById"],
			},
		);
		const context = buildContext(adapter, hookCalls);

		const result = await handleBenefitFulfillmentSweep(
			context,
			adapter,
			noopQueues,
			noopAdapter,
			API_VERSION,
		);

		expect(result).toEqual({ scanned: 1, redriven: 0, failed: 0, retried: 0 });
		expect(spies.casCalls).toEqual([
			{
				id: "bfl_0001",
				current: [BenefitFulfillmentStatus.PENDING],
				patch: {
					status: BenefitFulfillmentStatus.FAILED,
					last_error: "benefit grant is REVOKED",
					attempts: 10,
				},
			},
		]);
		expect(hookCalls).toHaveLength(0);
		expect(spies.createdEvents).toEqual([
			{ type: "customer.state_changed", object_id: CUSTOMER_ID },
		]);
	});

	it("terminal-fails a stale FAILED fulfillment whose grant was revoked instead of retrying it", async () => {
		const spies = {
			casCalls: [] as Array<{ id: string; current: string[]; patch: unknown }>,
			createdEvents: [] as Array<{ type: string; object_id?: string }>,
		};
		const hookCalls: unknown[] = [];
		const failedRow = makeFulfillment({
			status: BenefitFulfillmentStatus.FAILED,
			attempts: 2,
			last_error: "github api 500",
		});
		const adapter = buildInternalAdapter([failedRow], spies, {
			findStalePendingBenefitFulfillments:
				(async () => []) as unknown as PaymentContext["internalAdapter"]["findStalePendingBenefitFulfillments"],
			findStaleRetriableFailedBenefitFulfillments: (async () => [
				failedRow,
			]) as unknown as PaymentContext["internalAdapter"]["findStaleRetriableFailedBenefitFulfillments"],
			findBenefitGrantById: (async () => ({
				id: GRANT_ID,
				benefit_id: BENEFIT_ID,
				customer_id: CUSTOMER_ID,
				subscription_id: SUBSCRIPTION_ID,
				status: "REVOKED",
			})) as unknown as PaymentContext["internalAdapter"]["findBenefitGrantById"],
		});
		const context = buildContext(adapter, hookCalls);

		const result = await handleBenefitFulfillmentSweep(
			context,
			adapter,
			noopQueues,
			noopAdapter,
			API_VERSION,
		);

		expect(result).toEqual({ scanned: 1, redriven: 0, failed: 0, retried: 0 });
		expect(spies.casCalls).toEqual([
			{
				id: "bfl_0001",
				current: [BenefitFulfillmentStatus.FAILED],
				patch: {
					status: BenefitFulfillmentStatus.FAILED,
					last_error: "benefit grant is REVOKED",
					attempts: 10,
				},
			},
		]);
		expect(hookCalls).toHaveLength(0);
		expect(spies.createdEvents).toEqual([
			{ type: "customer.state_changed", object_id: CUSTOMER_ID },
		]);
	});
});
