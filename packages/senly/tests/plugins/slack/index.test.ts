import type { JobsOptions } from "bullmq";
import { describe, expect, it } from "vitest";

import type {
	SenlyPluginContext,
	SenlyUsageAlertNotification,
} from "@/core/plugins";
import { slack } from "@/core/plugins/slack";
import type { SlackClient } from "@/core/plugins/slack/types";
import {
	RetryUsageAlert,
	retryUsageAlert,
} from "@/core/plugins/usage-alert-retry";
import type { DBTransactionAdapter } from "@/core/types/db/adapter";
import { type Fake, partialFake } from "@/test-support/partial-fake";
import { createStagedTransaction } from "@/test-support/staged-transaction";

const CUSTOMER_ID = "cus_01923f3a7c2e70008000000000000001";
const BENEFIT_ID = "ben_slack_0001";
const GRANT_ID = "bgr_slack_0001";
const FULFILLMENT_ID = "bfl_slack_0001";
const INVITE_ID = "I01234567";

type ClientCalls = { inviteToChannel: unknown[] };

const makeFakeClient = (overrides: Partial<SlackClient> = {}) => {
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

type FulfillmentCreateInput = Parameters<
	SenlyPluginContext["internalAdapter"]["createBenefitFulfillment"]
>[0];
type FulfillmentPatch = Parameters<
	SenlyPluginContext["internalAdapter"]["updateBenefitFulfillmentStatusIfCurrent"]
>[2];
type RecordedEvent = Parameters<
	SenlyPluginContext["internalAdapter"]["createEvent"]
>[0];
type EnqueuedJob = { name: string; payload: unknown; options?: JobsOptions };
type AdapterUpdate = {
	id: string;
	currentStatuses: string[];
	patch: FulfillmentPatch;
};

type CtxParts = {
	ctx: SenlyPluginContext;
	enqueued: EnqueuedJob[];
	updates: AdapterUpdate[];
	created: FulfillmentCreateInput[];
	events: RecordedEvent[];
	commits: string[][];
};

const buildCtx = (
	adapterOverrides: Fake<SenlyPluginContext["internalAdapter"]> = {},
	{ failEventType }: { failEventType?: string } = {},
): CtxParts => {
	const enqueued: EnqueuedJob[] = [];
	const updates: AdapterUpdate[] = [];
	const created: FulfillmentCreateInput[] = [];
	const events: RecordedEvent[] = [];
	const tx = createStagedTransaction();
	let stateVersion = 0;

	const internalAdapter = partialFake<SenlyPluginContext["internalAdapter"]>({
		updateBenefitFulfillmentStatusIfCurrent: async (
			id,
			currentStatuses,
			patch,
		) => {
			tx.write(`status:${patch.status}`, () =>
				updates.push({ id, currentStatuses, patch }),
			);
			return { id, ...patch };
		},
		createBenefitFulfillment: async (input) => {
			created.push(input);
			return { id: FULFILLMENT_ID, ...input };
		},
		createEvent: async (input) => {
			if (input.type === failEventType) {
				throw new Error(`forced ${input.type} failure`);
			}
			tx.write(`event:${input.type}`, () => events.push(input));
			return { id: "evt_slack_0001", ...input };
		},
		bumpCustomerStateVersion: async (customerId) => {
			tx.write(`bump:${customerId}`, () => {});
			stateVersion += 1;
			return stateVersion;
		},
		findBenefitGrantById: async (id) => ({
			id,
			benefit_id: BENEFIT_ID,
			customer_id: CUSTOMER_ID,
			status: "GRANTED",
		}),
		...adapterOverrides,
	});

	const ctx: SenlyPluginContext = {
		...partialFake<SenlyPluginContext>({
			pluginId: "slack",
			namespace: "slack",
			appName: "Test",
			baseURL: "https://host/api/billing",
			version: "2026-11-26",
			secret: "s",
			options: { version: "2026-11-26" },
			adapter: {
				transaction: (callback) =>
					tx.adapter.transaction(() =>
						callback(partialFake<DBTransactionAdapter>({})),
					),
			},
			runtimeEvents: { emit: <T>(event: T) => event },
			logger: {
				set() {},
				debug() {},
				info() {},
				warn() {},
				error() {},
			},
			jobs: {
				enqueue: async <Payload>(
					name: string,
					payload: Payload,
					options?: JobsOptions,
				) => {
					enqueued.push({ name, payload, options });
					return null;
				},
			},
		}),
		internalAdapter,
	};

	return { ctx, enqueued, updates, created, events, commits: tx.commits };
};

const slackBenefit = (props: { channel_id?: string }) => ({
	id: BENEFIT_ID,
	type: "SLACK_CONNECT" as const,
	slug: "slack",
	name: "Community Slack",
	properties: props,
});

describe("Slack usage alerts", () => {
	const alertFor = (signal: AbortSignal) =>
		partialFake<SenlyUsageAlertNotification>({
			customerId: CUSTOMER_ID,
			idempotencyKey: "alert-1",
			signal,
			text: "8 of 10 units used.",
		});

	it("requires both a customer resolver and a client that supports direct messages", () => {
		expect(slack({ botToken: "xoxb" }).usageAlert).toBeUndefined();
		expect(
			slack({
				botToken: "xoxb",
				resolveUserId: () => "U01234567",
				client: makeFakeClient().client,
			}).usageAlert,
		).toBeUndefined();
	});

	it("skips channel IDs, missing users and canceled lookups before calling a custom client", async () => {
		const recipients: string[] = [];
		const { client } = makeFakeClient({
			async sendDirectMessage({ userId }) {
				recipients.push(userId);
			},
		});
		const controller = new AbortController();
		let target: string | null | Promise<string | null> = null;
		const deliver = slack({
			botToken: "xoxb",
			client,
			resolveUserId: ({ customerId }) =>
				customerId === CUSTOMER_ID ? target : null,
		}).usageAlert;
		if (!deliver) throw new Error("Missing Slack delivery");
		const event = alertFor(controller.signal);
		await deliver(event);
		target = "C01234567";
		await deliver(event);
		target = "W12345678";
		await deliver(event);
		const lookup = Promise.withResolvers<string>();
		target = lookup.promise;
		const pending = deliver(event);
		controller.abort();
		lookup.resolve("U01234567");
		await expect(pending).rejects.toMatchObject({ name: "AbortError" });
		expect(recipients).toEqual(["W12345678"]);
	});

	it("retries a failed recipient lookup with any requested delay and leaves uncertain sends alone", async () => {
		const uncertain = new Error("Lost the response to a direct message");
		const { client } = makeFakeClient({
			async sendDirectMessage() {
				throw uncertain;
			},
		});
		let failure: Error | undefined = new Error("Resolver unavailable");
		const deliver = slack({
			botToken: "xoxb",
			client,
			resolveUserId() {
				if (failure) throw failure;
				return "U01234567";
			},
		}).usageAlert;
		if (!deliver) throw new Error("Missing Slack delivery");
		const event = alertFor(new AbortController().signal);
		await expect(deliver(event)).rejects.toBeInstanceOf(RetryUsageAlert);
		failure = retryUsageAlert(2_500);
		await expect(deliver(event)).rejects.toMatchObject({ retryAfterMs: 2_500 });
		failure = undefined;
		await expect(deliver(event)).rejects.toBe(uncertain);
	});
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
	it("allows only one worker to send a reserved invitation", async () => {
		const { client, calls } = makeFakeClient();
		let attempts = 0;
		const { ctx } = buildCtx({
			findBenefitById: async () => slackBenefit({ channel_id: "C0AABBCC" }),
			findCustomerById: async () => ({
				id: CUSTOMER_ID,
				email: "ada@example.com",
			}),
			findBenefitFulfillmentByGrantAndProvider: async () => ({
				id: FULFILLMENT_ID,
				status: "PENDING",
				attempts: 0,
			}),
			updateBenefitFulfillmentStatusIfCurrent: async (
				id,
				_statuses,
				patch,
				expected,
			) => {
				if (patch.status === "PENDING") {
					if (expected !== attempts) return null;
					attempts++;
				}
				return { id, ...patch };
			},
		});
		const jobs = slack({ botToken: "xoxb", client }).jobs?.();
		const run = () =>
			jobs?.deliver.handler(
				{
					benefitGrantId: GRANT_ID,
					benefitId: BENEFIT_ID,
					customerId: CUSTOMER_ID,
				},
				ctx,
			);
		await Promise.all([run(), run()]);
		expect(calls.inviteToChannel).toHaveLength(1);
	});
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
		await plugin.jobs?.().deliver.handler(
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
		expect([...(delivered?.currentStatuses ?? [])].sort()).toEqual([
			"FAILED",
			"PENDING",
			"REVOCATION_REQUIRED",
		]);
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

		await plugin.jobs?.().deliver.handler(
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
				throw Object.assign(new Error("slack api: channel_not_found"), {
					code: "SLACK_INVITE_FAILED",
				});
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

		await expect(
			plugin.jobs?.().deliver.handler(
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
		expect(failedEvent?.data).toMatchObject({
			error: { message: expect.stringContaining("channel_not_found") },
		});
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
		await plugin.jobs?.().deliver.handler(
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
			throw Object.assign(new Error("slack api: channel_not_found"), {
				code: "SLACK_INVITE_FAILED",
			});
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
			["status:PENDING"],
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

		expect(commits).toEqual([["status:PENDING"], failedCommit]);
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
		expect(commits).toEqual([["status:PENDING"], failedCommit]);
		expect(updates.at(-1)?.patch.attempts).toBe(10);
	});

	it("rolls back the FAILED CAS when the event write after it fails and rethrows the delivery error", async () => {
		const { run, commits, updates } = deliverWith({
			client: apiDown,
			failEventType: "benefit_fulfillment.failed",
		});

		await expect(run()).rejects.toThrow("slack api: channel_not_found");

		expect(commits).toEqual([["status:PENDING"]]);
		expect(updates[0]?.patch.metadata?.invite_unconfirmed).toBe(true);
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
