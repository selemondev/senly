import { describe, expect, it } from "vitest";

import type { SenlyPluginContext } from "@/core/plugins";
import { slack } from "@/core/plugins/slack";
import type { SlackClient } from "@/core/plugins/slack/types";
import { createStagedTransaction } from "@/test-support/staged-transaction";

const CUSTOMER_ID = "cus_01923f3a7c2e70008000000000000001";
const BENEFIT_ID = "ben_slack_0001";
const GRANT_ID = "bgr_slack_0001";
const FULFILLMENT_ID = "bfl_slack_0001";
const INVITE_ID = "I01234567";

type ClientCalls = { inviteToChannel: unknown[] };

const makeFakeClient = (
	overrides: Partial<SlackClient> = {},
): { client: SlackClient; calls: ClientCalls } => {
	const calls: ClientCalls = { inviteToChannel: [] };
	const client: SlackClient = {
		inviteToChannel: async (input) => {
			calls.inviteToChannel.push(input);
			return { inviteId: INVITE_ID };
		},
		...overrides,
	};
	return { client, calls };
};

type EnqueuedJob = { name: string; payload: unknown; options?: unknown };
type AdapterUpdate = {
	id: string;
	currentStatuses: string[];
	patch: Record<string, unknown>;
};

type CtxParts = {
	ctx: SenlyPluginContext;
	enqueued: EnqueuedJob[];
	updates: AdapterUpdate[];
	created: unknown[];
	events: Record<string, unknown>[];
	commits: string[][];
};

const buildCtx = (
	adapterOverrides: Record<string, unknown> = {},
	{ failEventType }: { failEventType?: string } = {},
): CtxParts => {
	const enqueued: EnqueuedJob[] = [];
	const updates: AdapterUpdate[] = [];
	const created: unknown[] = [];
	// emitBenefitFulfillmentEvent writes its durable event rows through internalAdapter.createEvent.
	const events: Record<string, unknown>[] = [];
	const tx = createStagedTransaction();
	let stateVersion = 0;

	const internalAdapter = {
		updateBenefitFulfillmentStatusIfCurrent: async (
			id: string,
			currentStatuses: string[],
			patch: Record<string, unknown>,
		) => {
			tx.write(`status:${patch.status}`, () =>
				updates.push({ id, currentStatuses, patch }),
			);
			return { id, ...patch };
		},
		createBenefitFulfillment: async (input: unknown) => {
			created.push(input);
			return { id: FULFILLMENT_ID, ...(input as object) };
		},
		createEvent: async (input: Record<string, unknown>) => {
			if (input.type === failEventType) {
				throw new Error(`forced ${input.type} failure`);
			}
			tx.write(`event:${input.type}`, () => events.push(input));
			return { id: "evt_slack_0001", ...input };
		},
		bumpCustomerStateVersion: async (customerId: string) => {
			tx.write(`bump:${customerId}`, () => {});
			stateVersion += 1;
			return stateVersion;
		},
		findBenefitGrantById: async (id: string) => ({
			id,
			benefit_id: BENEFIT_ID,
			customer_id: CUSTOMER_ID,
			status: "GRANTED",
		}),
		...adapterOverrides,
	} as unknown as SenlyPluginContext["internalAdapter"];

	const ctx = {
		pluginId: "slack",
		namespace: "slack",
		appName: "Test",
		baseURL: "https://host/api/billing",
		version: "2026-08-27",
		options: { secret: "s", version: "2026-08-27" },
		adapter: tx.adapter,
		internalAdapter,
		// emitBenefitFulfillmentEvent publishes after the durable write, so a no-op emit is enough.
		runtimeEvents: { emit: (event: unknown) => event },
		logger: {
			set() {},
			debug() {},
			info() {},
			warn() {},
			error() {},
		},
		jobs: {
			enqueue: async (name: string, payload: unknown, options?: unknown) => {
				enqueued.push({ name, payload, options });
			},
		},
	} as unknown as SenlyPluginContext;

	return { ctx, enqueued, updates, created, events, commits: tx.commits };
};

const slackBenefit = (props: Record<string, unknown>) => ({
	id: BENEFIT_ID,
	type: "SLACK_CONNECT",
	slug: "slack",
	name: "Community Slack",
	properties: props,
});

describe("slack onBenefitGranted hook", () => {
	it("creates a PENDING fulfillment and enqueues deliver for SLACK_CONNECT benefits", async () => {
		const { client } = makeFakeClient();
		const { ctx, enqueued, created } = buildCtx({
			findBenefitFulfillmentByGrantAndProvider: async () => null,
		});

		const plugin = slack({ botToken: "xoxb", client });
		await plugin.hooks?.onBenefitGranted?.(
			{
				benefitGrantId: GRANT_ID,
				benefitId: BENEFIT_ID,
				customerId: CUSTOMER_ID,
				benefitType: "SLACK_CONNECT",
			},
			ctx,
		);

		expect(created).toHaveLength(1);
		const deliver = enqueued.find((j) => j.name === "deliver");
		expect(deliver?.options).toMatchObject({
			jobId: `slack-deliver-${GRANT_ID}`,
			attempts: 5,
		});
		expect(deliver?.payload).toMatchObject({
			benefitGrantId: GRANT_ID,
			benefitId: BENEFIT_ID,
			customerId: CUSTOMER_ID,
		});
	});

	it("ignores non-SLACK_CONNECT benefits", async () => {
		const { client } = makeFakeClient();
		const { ctx, enqueued, created } = buildCtx();

		const plugin = slack({ botToken: "xoxb", client });
		await plugin.hooks?.onBenefitGranted?.(
			{
				benefitGrantId: GRANT_ID,
				benefitId: BENEFIT_ID,
				customerId: CUSTOMER_ID,
				benefitType: "LICENSE_KEYS",
			},
			ctx,
		);

		expect(created).toHaveLength(0);
		expect(enqueued).toHaveLength(0);
	});
});

describe("slack deliver job", () => {
	it("invites the customer's email and marks the fulfillment DELIVERED", async () => {
		const { client, calls } = makeFakeClient();
		const { ctx, updates, events } = buildCtx({
			findBenefitById: async () => slackBenefit({ channel_id: "C0AABBCC" }),
			findBenefitFulfillmentByGrantAndProvider: async () => ({
				id: FULFILLMENT_ID,
				benefit_grant_id: GRANT_ID,
				provider: "SLACK_CONNECT",
				status: "PENDING",
				attempts: 0,
			}),
			findCustomerById: async () => ({
				id: CUSTOMER_ID,
				email: "ada@example.com",
			}),
		});

		const plugin = slack({ botToken: "xoxb", client });
		const jobs = plugin.jobs?.() as any;
		await jobs.deliver.handler(
			{
				benefitGrantId: GRANT_ID,
				benefitId: BENEFIT_ID,
				customerId: CUSTOMER_ID,
			},
			ctx,
		);

		expect(calls.inviteToChannel).toHaveLength(1);
		expect(calls.inviteToChannel[0]).toMatchObject({
			channel: "C0AABBCC",
			email: "ada@example.com",
			botToken: "xoxb",
		});

		const delivered = updates.find((u) => u.patch.status === "DELIVERED");
		expect(delivered).toBeDefined();
		expect(delivered?.currentStatuses).toEqual(["PENDING", "FAILED"]);
		expect(delivered?.patch.external_ref).toBe(INVITE_ID);

		const deliveredEvent = events.find(
			(e) => e.type === "benefit_fulfillment.delivered",
		);
		expect(deliveredEvent).toBeDefined();
		expect(deliveredEvent?.object_type).toBe("benefit_fulfillment");
		expect(deliveredEvent?.object_id).toBe(FULFILLMENT_ID);
	});

	it("never sends the invite when the grant was revoked", async () => {
		const { client, calls } = makeFakeClient();
		const { ctx, updates, events } = buildCtx({
			findBenefitById: async () => slackBenefit({ channel_id: "C0AABBCC" }),
			findBenefitFulfillmentByGrantAndProvider: async () => ({
				id: FULFILLMENT_ID,
				benefit_grant_id: GRANT_ID,
				provider: "SLACK_CONNECT",
				status: "PENDING",
				attempts: 0,
			}),
			findBenefitGrantById: async (id: string) => ({
				id,
				benefit_id: BENEFIT_ID,
				customer_id: CUSTOMER_ID,
				status: "REVOKED",
			}),
			findCustomerById: async () => ({
				id: CUSTOMER_ID,
				email: "ada@example.com",
			}),
		});

		const plugin = slack({ botToken: "xoxb", client });
		await plugin.jobs?.().deliver.handler(
			{
				benefitGrantId: GRANT_ID,
				benefitId: BENEFIT_ID,
				customerId: CUSTOMER_ID,
			},
			ctx,
		);

		expect(calls.inviteToChannel).toHaveLength(0);
		expect(updates.find((u) => u.patch.status === "DELIVERED")).toBeUndefined();
		expect(events).toHaveLength(0);
	});

	it("marks FAILED without rethrow and makes NO invite call when the customer has no email", async () => {
		const { client, calls } = makeFakeClient();
		const { ctx, updates, events } = buildCtx({
			findBenefitById: async () => slackBenefit({ channel_id: "C0AABBCC" }),
			findBenefitFulfillmentByGrantAndProvider: async () => ({
				id: FULFILLMENT_ID,
				benefit_grant_id: GRANT_ID,
				provider: "SLACK_CONNECT",
				status: "PENDING",
				attempts: 0,
			}),
			findCustomerById: async () => ({ id: CUSTOMER_ID, email: "" }),
		});

		const plugin = slack({ botToken: "xoxb", client });
		const jobs = plugin.jobs?.() as any;

		// Resolves (no throw) — a missing email is a permanent failure.
		await jobs.deliver.handler(
			{
				benefitGrantId: GRANT_ID,
				benefitId: BENEFIT_ID,
				customerId: CUSTOMER_ID,
			},
			ctx,
		);

		expect(calls.inviteToChannel).toHaveLength(0);
		const failed = updates.find((u) => u.patch.status === "FAILED");
		expect(failed).toBeDefined();
		expect(failed?.currentStatuses).toEqual(["PENDING"]);
		expect(failed?.patch.last_error).toBe("customer has no email");

		const failedEvent = events.find(
			(e) => e.type === "benefit_fulfillment.failed",
		);
		expect(failedEvent).toBeDefined();
		expect(failedEvent?.object_id).toBe(FULFILLMENT_ID);
	});

	it("marks the fulfillment FAILED and rethrows when the invite call throws", async () => {
		const { client } = makeFakeClient({
			inviteToChannel: async () => {
				throw new Error("slack api: channel_not_found");
			},
		});
		const { ctx, updates, events } = buildCtx({
			findBenefitById: async () => slackBenefit({ channel_id: "C0AABBCC" }),
			findBenefitFulfillmentByGrantAndProvider: async () => ({
				id: FULFILLMENT_ID,
				benefit_grant_id: GRANT_ID,
				provider: "SLACK_CONNECT",
				status: "PENDING",
				attempts: 1,
			}),
			findCustomerById: async () => ({
				id: CUSTOMER_ID,
				email: "ada@example.com",
			}),
		});

		const plugin = slack({ botToken: "xoxb", client });
		const jobs = plugin.jobs?.() as any;

		await expect(
			jobs.deliver.handler(
				{
					benefitGrantId: GRANT_ID,
					benefitId: BENEFIT_ID,
					customerId: CUSTOMER_ID,
				},
				ctx,
			),
		).rejects.toThrow("channel_not_found");

		const failed = updates.find((u) => u.patch.status === "FAILED");
		expect(failed).toBeDefined();
		expect(failed?.currentStatuses).toEqual(["PENDING"]);
		expect(failed?.patch.attempts).toBe(2);
		expect(failed?.patch.last_error).toContain("channel_not_found");

		const failedEvent = events.find(
			(e) => e.type === "benefit_fulfillment.failed",
		);
		expect(failedEvent).toBeDefined();
		expect(failedEvent?.object_id).toBe(FULFILLMENT_ID);
		expect((failedEvent?.data as any)?.error?.message).toContain(
			"channel_not_found",
		);
	});

	it("is a no-op when the fulfillment is already DELIVERED", async () => {
		const { client, calls } = makeFakeClient();
		const { ctx, updates } = buildCtx({
			findBenefitById: async () => slackBenefit({ channel_id: "C0AABBCC" }),
			findBenefitFulfillmentByGrantAndProvider: async () => ({
				id: FULFILLMENT_ID,
				benefit_grant_id: GRANT_ID,
				provider: "SLACK_CONNECT",
				status: "DELIVERED",
				attempts: 0,
			}),
			findCustomerById: async () => ({
				id: CUSTOMER_ID,
				email: "ada@example.com",
			}),
		});

		const plugin = slack({ botToken: "xoxb", client });
		const jobs = plugin.jobs?.() as any;
		await jobs.deliver.handler(
			{
				benefitGrantId: GRANT_ID,
				benefitId: BENEFIT_ID,
				customerId: CUSTOMER_ID,
			},
			ctx,
		);

		expect(calls.inviteToChannel).toHaveLength(0);
		expect(updates).toHaveLength(0);
	});
});

describe("slack deliver job transactions", () => {
	const deliverWith = ({
		client: clientOverrides = {},
		email = "ada@example.com",
		failEventType,
	}: {
		client?: Partial<SlackClient>;
		email?: string;
		failEventType?: string;
	} = {}) => {
		const { client } = makeFakeClient(clientOverrides);
		const parts = buildCtx(
			{
				findBenefitById: async () => slackBenefit({ channel_id: "C0AABBCC" }),
				findBenefitFulfillmentByGrantAndProvider: async () => ({
					id: FULFILLMENT_ID,
					benefit_grant_id: GRANT_ID,
					provider: "SLACK_CONNECT",
					status: "PENDING",
					attempts: 0,
				}),
				findCustomerById: async () => ({ id: CUSTOMER_ID, email }),
			},
			{ failEventType },
		);
		const plugin = slack({ botToken: "xoxb", client });
		const run = async () =>
			plugin.jobs?.().deliver.handler(
				{
					benefitGrantId: GRANT_ID,
					benefitId: BENEFIT_ID,
					customerId: CUSTOMER_ID,
				},
				parts.ctx,
			);
		return { ...parts, run };
	};

	const apiDown = {
		inviteToChannel: async (): Promise<never> => {
			throw new Error("slack api: channel_not_found");
		},
	};

	const failedCommit = [
		`bump:${CUSTOMER_ID}`,
		"event:customer.state_changed",
		"status:FAILED",
		"event:benefit_fulfillment.failed",
	];

	it("commits the DELIVERED CAS, its event and one customer.state_changed in one transaction", async () => {
		const { run, commits, events } = deliverWith();

		await run();

		expect(commits).toEqual([
			[
				`bump:${CUSTOMER_ID}`,
				"event:customer.state_changed",
				"status:DELIVERED",
				"event:benefit_fulfillment.delivered",
			],
		]);
		expect(
			events.find((e) => e.type === "customer.state_changed"),
		).toMatchObject({
			object_type: "customer",
			object_id: CUSTOMER_ID,
			data: { customer_id: CUSTOMER_ID, version: 1 },
		});
	});

	it("commits the FAILED CAS, its event and one customer.state_changed in one transaction", async () => {
		const { run, commits } = deliverWith({ client: apiDown });

		await expect(run()).rejects.toThrow("slack api: channel_not_found");

		expect(commits).toEqual([failedCommit]);
	});

	it("commits the no-email FAILED CAS, its event and one customer.state_changed in one transaction", async () => {
		const { run, commits } = deliverWith({ email: "" });

		await run();

		expect(commits).toEqual([failedCommit]);
	});

	it("rolls back the DELIVERED CAS when the event write after it fails", async () => {
		const { run, commits, updates } = deliverWith({
			failEventType: "benefit_fulfillment.delivered",
		});

		await expect(run()).rejects.toThrow(
			"forced benefit_fulfillment.delivered failure",
		);

		expect(updates.find((u) => u.patch.status === "DELIVERED")).toBeUndefined();
		expect(commits).toEqual([failedCommit]);
	});

	it("rolls back the FAILED CAS when the event write after it fails and rethrows the delivery error", async () => {
		const { run, commits, updates } = deliverWith({
			client: apiDown,
			failEventType: "benefit_fulfillment.failed",
		});

		await expect(run()).rejects.toThrow("slack api: channel_not_found");

		expect(commits).toEqual([]);
		expect(updates).toEqual([]);
	});

	it("leaves a no-email fulfillment PENDING and rethrows when the event write fails", async () => {
		const { run, commits, updates } = deliverWith({
			email: "",
			failEventType: "benefit_fulfillment.failed",
		});

		await expect(run()).rejects.toThrow(
			"forced benefit_fulfillment.failed failure",
		);

		expect(commits).toEqual([]);
		expect(updates).toEqual([]);
	});
});

describe("slack revoke job", () => {
	it("never throws (Slack Connect invites are not API-revocable)", async () => {
		const { client } = makeFakeClient();
		const { ctx } = buildCtx();

		const plugin = slack({ botToken: "xoxb", client });
		const jobs = plugin.jobs?.() as any;

		await expect(
			jobs.revoke.handler(
				{
					benefitGrantId: GRANT_ID,
					benefitId: BENEFIT_ID,
					customerId: CUSTOMER_ID,
				},
				ctx,
			),
		).resolves.toBeUndefined();
	});
});
