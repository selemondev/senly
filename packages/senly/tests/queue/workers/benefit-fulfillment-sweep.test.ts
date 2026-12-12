// The stubbed adapter leaves the real SQL and cross-connection CAS races uncovered here.

import { BenefitFulfillmentStatus } from "@senly/shared";
import { describe, expect, it } from "vitest";

import { handleBenefitFulfillmentSweep } from "@/core/queue/workers/benefit-fulfillment";
import type { BenefitFulfillmentResponse } from "@/core/schemas";
import type { PaymentContext } from "@/core/types/context";
import type { DBAdapter } from "@/core/types/db/adapter";
import type { InternalQueues } from "@/core/types/queues.interface";
import type { ApiVersion } from "@/core/utils/version";
import { type Fake, partialFake } from "@/test-support/partial-fake";

const GRANT_ID = "bgr_0001";
const BENEFIT_ID = "ben_discord_0001";
const CUSTOMER_ID = "cus_0001";
const SUBSCRIPTION_ID = "sub_0001";

const RECENT_SECONDS = Math.floor(Date.now() / 1000) - 3600;
const OLD_SECONDS = Math.floor(Date.now() / 1000) - 40 * 24 * 60 * 60;

type FulfillmentRow = BenefitFulfillmentResponse;

type FulfillmentPatch = Parameters<
	PaymentContext["internalAdapter"]["updateBenefitFulfillmentStatusIfCurrent"]
>[2];

type SweepSpies = {
	casCalls: Array<{ id: string; current: string[]; patch: FulfillmentPatch }>;
	createdEvents: Array<{ type: string; object_id?: string }>;
};

const createSpies = (): SweepSpies => ({
	casCalls: [],
	createdEvents: [],
});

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
	spies: SweepSpies,
	overrides: Fake<PaymentContext["internalAdapter"]> = {},
) =>
	partialFake<PaymentContext["internalAdapter"]>({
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
			patch: FulfillmentPatch,
		) => {
			spies.casCalls.push({ id, current, patch });
			const row = fulfillments.find((f) => f.id === id);
			if (!row) return null;
			return {
				...row,
				...patch,
			};
		},
		createEvent: async (event) => {
			spies.createdEvents.push({
				type: event.type,
				object_id: event.object_id,
			});
			return { id: "evt_0001", type: event.type };
		},
		bumpCustomerStateVersion: async () => 1,
		...overrides,
	});

const buildContext = (
	internalAdapter: PaymentContext["internalAdapter"],
	hookCalls: unknown[],
) =>
	partialFake<PaymentContext>({
		options: { version: "2026-11-26" },
		version: "2026-11-26",
		appName: "Test",
		baseURL: "https://merchant.example.com",
		tunnelURL: undefined,
		internalAdapter,
		runtimeEvents: { emit: <T>(e: T) => e },
		logger: { error: () => {}, warn: () => {}, info: () => {} },
		plugins: [
			{
				id: "discord",
				plugin: {
					hooks: {
						onBenefitGranted: async (event) => {
							hookCalls.push(event);
						},
					},
				},
				pluginContext: {},
			},
		],
	});

const noopQueues = partialFake<InternalQueues>({});
const noopAdapter = partialFake<DBAdapter>({
	transaction: (fn) => fn(partialFake<DBAdapter>({})),
});
const API_VERSION: ApiVersion = "2026-11-26";

describe("handleBenefitFulfillmentSweep", () => {
	it("re-drives a stuck fulfillment under the attempt cap via onBenefitGranted", async () => {
		const spies = createSpies();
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
		const spies = createSpies();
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

	it("surfaces a crashed Slack invitation without sending a second invite", async () => {
		const spies = createSpies();
		const calls: unknown[] = [];
		const adapter = buildInternalAdapter(
			[
				makeFulfillment({
					provider: "SLACK_CONNECT",
					metadata: { invite_unconfirmed: true },
					attempts: 1,
				}),
			],
			spies,
		);
		await handleBenefitFulfillmentSweep(
			buildContext(adapter, calls),
			adapter,
			noopQueues,
			noopAdapter,
			API_VERSION,
		);
		expect(calls).toEqual([]);
		expect(spies.casCalls[0]?.patch).toMatchObject({
			status: "FAILED",
			attempts: 10,
			last_error: expect.stringContaining("Verify the invitation"),
		});
	});
	it("terminal-fails a fulfillment that has been PENDING past the age cap (attempts never accumulated)", async () => {
		const spies = createSpies();
		const hookCalls: unknown[] = [];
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
		const spies = createSpies();
		const hookCalls: unknown[] = [];
		const failedRow = makeFulfillment({
			status: BenefitFulfillmentStatus.FAILED,
			attempts: 2,
			last_error: "customer has no email",
		});
		const adapter = buildInternalAdapter([failedRow], spies, {
			findStalePendingBenefitFulfillments: async () => [],
			findStaleRetriableFailedBenefitFulfillments: async () => [failedRow],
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
		const spies = createSpies();
		const hookCalls: unknown[] = [];
		const rows = [
			makeFulfillment({ id: "bfl_boom", attempts: 1 }),
			makeFulfillment({ id: "bfl_ok", attempts: 1 }),
		];
		let calls = 0;
		const adapter = buildInternalAdapter(rows, spies, {
			findBenefitGrantById: async () => {
				calls += 1;
				if (calls === 1) throw new Error("boom");
				return {
					id: GRANT_ID,
					benefit_id: BENEFIT_ID,
					customer_id: CUSTOMER_ID,
					subscription_id: SUBSCRIPTION_ID,
					status: "GRANTED",
				};
			},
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
		const spies = createSpies();
		const hookCalls: unknown[] = [];
		const adapter = buildInternalAdapter(
			[makeFulfillment({ attempts: 1 })],
			spies,
			{
				findBenefitGrantById: async () => ({
					id: GRANT_ID,
					benefit_id: BENEFIT_ID,
					customer_id: CUSTOMER_ID,
					subscription_id: SUBSCRIPTION_ID,
					status: "REVOKED",
				}),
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
		const spies = createSpies();
		const hookCalls: unknown[] = [];
		const failedRow = makeFulfillment({
			status: BenefitFulfillmentStatus.FAILED,
			attempts: 2,
			last_error: "github api 500",
		});
		const adapter = buildInternalAdapter([failedRow], spies, {
			findStalePendingBenefitFulfillments: async () => [],
			findStaleRetriableFailedBenefitFulfillments: async () => [failedRow],
			findBenefitGrantById: async () => ({
				id: GRANT_ID,
				benefit_id: BENEFIT_ID,
				customer_id: CUSTOMER_ID,
				subscription_id: SUBSCRIPTION_ID,
				status: "REVOKED",
			}),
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
