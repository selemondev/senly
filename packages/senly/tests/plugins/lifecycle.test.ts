import { EventsEnum, PluginHookDeliveryStatus } from "@senly/shared";
import { describe, expect, test, vi } from "vitest";

import { runWithTransaction } from "@/core/context";
import {
	queuePluginLifecycleHook,
	queuePluginLifecycleHookForEvent as queueEvent,
	replayPluginHookDeliveries,
	startPluginHookReplay,
} from "@/core/plugins/lifecycle";
import type {
	LifecycleRecordReader,
	PluginHookDeliveryStore,
} from "@/core/plugins/lifecycle";
import type { ResolvedSenlyPlugin } from "@/core/plugins/link";
import type { PluginHookDeliveryRecord } from "@/core/types/context";
import type { DBAdapter } from "@/core/types/db/adapter";
import { partialFake } from "@/test-support/partial-fake";

type StoredDelivery = PluginHookDeliveryRecord & {
	status: PluginHookDeliveryStatus;
	error: string | null;
};

type StoredEvent = Parameters<typeof queueEvent>[2];

interface StoreKit {
	store: LifecycleRecordReader & PluginHookDeliveryStore;
	deliveries: StoredDelivery[];
	events: Map<string, StoredEvent>;
}

const createStore = (): StoreKit => {
	const deliveries: StoredDelivery[] = [];
	const events = new Map<string, StoredEvent>();
	let sequence = 0;
	const store = partialFake<LifecycleRecordReader & PluginHookDeliveryStore>({
		findInvoiceById: async (id: string) => ({ id, customer_id: "cus_1" }),
		findCustomerById: async (id: string) => ({ id }),
		findRefundById: async () => null,
		findPaymentIntentById: async () => null,
		findEventById: async (id: string) => events.get(id) ?? null,
		createPluginHookDeliveries: async (
			eventId: string,
			entries: readonly { plugin_id: string; hook: string }[],
		) =>
			entries.map((entry) => {
				const row: StoredDelivery = {
					id: `phd_${String(++sequence).padStart(6, "0")}`,
					event_id: eventId,
					plugin_id: entry.plugin_id,
					hook: entry.hook,
					claimed_at: null,
					status: PluginHookDeliveryStatus.PENDING,
					error: null,
				};
				deliveries.push(row);
				return { ...row };
			}),
		claimPluginHookDelivery: async ({
			id,
			claimed_at,
		}: Pick<PluginHookDeliveryRecord, "id" | "claimed_at">) => {
			const row = deliveries.find((entry) => entry.id === id);
			if (
				!row ||
				row.status !== PluginHookDeliveryStatus.PENDING ||
				row.claimed_at?.getTime() !== claimed_at?.getTime()
			) {
				return false;
			}
			row.claimed_at = new Date();
			return true;
		},
		completePluginHookDelivery: async (id: string) => {
			const index = deliveries.findIndex(
				(entry) =>
					entry.id === id && entry.status === PluginHookDeliveryStatus.PENDING,
			);
			if (index !== -1) deliveries.splice(index, 1);
		},
		failPluginHookDelivery: async (id: string, error: string) => {
			const row = deliveries.find(
				(entry) =>
					entry.id === id && entry.status === PluginHookDeliveryStatus.PENDING,
			);
			if (row)
				Object.assign(row, { status: PluginHookDeliveryStatus.FAILED, error });
		},
		listPendingPluginHookDeliveries: async ({
			after,
			limit,
		}: {
			after?: string;
			limit: number;
		}) =>
			deliveries
				.filter(
					(entry) =>
						entry.status === PluginHookDeliveryStatus.PENDING &&
						(!after || entry.id > after),
				)
				.slice(0, limit)
				.map(({ status: _status, error: _error, ...row }) => ({ ...row })),
	});
	return { store, deliveries, events };
};

const records = createStore().store;

let nextEventId = 0;
const queuePluginLifecycleHookForEvent = (
	plugins: readonly ResolvedSenlyPlugin[],
	store: LifecycleRecordReader & PluginHookDeliveryStore,
	event: Omit<Parameters<typeof queueEvent>[2], "id">,
) => queueEvent(plugins, store, { ...event, id: `evt_${++nextEventId}` });

const nextTurn = () => {
	const { promise, resolve } = Promise.withResolvers<void>();
	setImmediate(resolve);
	return promise;
};

const resolvedPlugin = (calls: string[]): ResolvedSenlyPlugin =>
	partialFake<ResolvedSenlyPlugin>({
		id: "observer",
		plugin: {
			id: "observer",
			hooks: {
				onCustomerResolved: async ({
					customerId,
					authSubjectId,
				}: {
					customerId: string;
					authSubjectId?: string;
				}) => {
					calls.push(`resolved:${customerId}:${authSubjectId}`);
				},
				onCustomerCreated: async ({ customerId }: { customerId: string }) => {
					calls.push(`customer:${customerId}`);
				},
				onSubscriptionCreated: async ({
					subscriptionId,
				}: {
					subscriptionId: string;
				}) => {
					calls.push(`subscription-created:${subscriptionId}`);
				},
				onSubscriptionUpdated: async ({
					subscriptionId,
				}: {
					subscriptionId: string;
				}) => {
					calls.push(`subscription-updated:${subscriptionId}`);
				},
				onInvoicePaid: async ({ invoiceId }: { invoiceId: string }) => {
					calls.push(`invoice:${invoiceId}`);
				},
				onPaymentSucceeded: async ({
					paymentIntentId,
				}: {
					paymentIntentId: string;
				}) => {
					calls.push(`payment:${paymentIntentId}`);
				},
			},
		},
		pluginContext: {},
	});

describe("plugin lifecycle bridge", () => {
	test("recovers missed alerts after startup and stops retrying when the app closes", async () => {
		const { store } = createStore();
		const queued: string[] = [];
		const plugin = partialFake<ResolvedSenlyPlugin>({
			id: "chat",
			plugin: { id: "chat", usageAlert() {} },
			pluginContext: { logger: { error() {} } },
			jobQueue: {
				async add(_name, { deliveryId }) {
					queued.push(deliveryId);
					return {};
				},
			},
		});
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
		const stop = startPluginHookReplay([plugin], store);
		try {
			await vi.advanceTimersByTimeAsync(90_000);
			const missed: string[] = [];
			for (let i = 0; i < 205; i++) {
				const rows = await store.createPluginHookDeliveries(`evt_${i}`, [
					{ plugin_id: plugin.id, hook: "usageAlert" },
				]);
				for (const row of rows) missed.push(row.id);
			}
			await vi.advanceTimersByTimeAsync(30_000);
			expect(queued).toEqual(missed);
			stop();
			await vi.advanceTimersByTimeAsync(120_000);
			expect(queued).toEqual(missed);
		} finally {
			stop();
			vi.useRealTimers();
		}
	});

	test("maps durable core events to the advertised lifecycle hooks", async () => {
		const calls: string[] = [];
		const plugins = [resolvedPlugin(calls)];

		await queuePluginLifecycleHookForEvent(plugins, records, {
			type: EventsEnum.CUSTOMER_CREATED,
			object_id: "cus_1",
		});
		await queuePluginLifecycleHookForEvent(plugins, records, {
			type: EventsEnum.SUBSCRIPTION_CREATED,
			object_id: "sub_1",
		});
		for (const type of [
			EventsEnum.SUBSCRIPTION_UPDATED,
			EventsEnum.SUBSCRIPTION_CANCELED,
			EventsEnum.SUBSCRIPTION_PAUSED,
			EventsEnum.SUBSCRIPTION_RESUMED,
		]) {
			await queuePluginLifecycleHookForEvent(plugins, records, {
				type,
				object_id: "sub_1",
			});
		}
		await queuePluginLifecycleHookForEvent(plugins, records, {
			type: EventsEnum.INVOICE_PAID,
			object_id: "in_1",
		});
		await queuePluginLifecycleHookForEvent(plugins, records, {
			type: EventsEnum.PAYMENT_INTENT_SUCCEEDED,
			object_id: "pi_1",
		});
		await queuePluginLifecycleHookForEvent(plugins, records, {
			type: EventsEnum.PAYMENT_INTENT_UPDATED,
			object_id: "pi_2",
			data: {
				payment_intent: { status: "SUCCEEDED" },
			},
		});
		await queuePluginLifecycleHookForEvent(plugins, records, {
			type: EventsEnum.PAYMENT_INTENT_UPDATED,
			object_id: "pi_3",
			data: {
				payment_intent: { status: "PROCESSING" },
			},
		});

		await vi.waitFor(() => expect(calls).toHaveLength(9));
		expect(calls).toEqual([
			"customer:cus_1",
			"subscription-created:sub_1",
			"subscription-updated:sub_1",
			"subscription-updated:sub_1",
			"subscription-updated:sub_1",
			"subscription-updated:sub_1",
			"invoice:in_1",
			"payment:pi_1",
			"payment:pi_2",
		]);
	});

	test("runs hooks only after the surrounding transaction commits", async () => {
		const calls: string[] = [];
		const adapter = partialFake<DBAdapter>({});
		adapter.transaction = async (callback) => callback(adapter);

		await runWithTransaction(adapter, async () => {
			await queuePluginLifecycleHook(
				[resolvedPlugin(calls)],
				"onCustomerCreated",
				{ customerId: "cus_committed" },
			);
			expect(calls).toEqual([]);
		});
		expect(calls).toEqual(["customer:cus_committed"]);

		await expect(
			runWithTransaction(adapter, async () => {
				await queuePluginLifecycleHook(
					[resolvedPlugin(calls)],
					"onCustomerCreated",
					{ customerId: "cus_rolled_back" },
				);
				throw new Error("rollback");
			}),
		).rejects.toThrow("rollback");
		expect(calls).toEqual(["customer:cus_committed"]);
	});

	test("dispatches identity-bridge resolution explicitly", async () => {
		const calls: string[] = [];

		await queuePluginLifecycleHook(
			[resolvedPlugin(calls)],
			"onCustomerResolved",
			{ customerId: "cus_1", authSubjectId: "auth_1" },
		);

		expect(calls).toEqual(["resolved:cus_1:auth_1"]);
	});

	test("moves on to the next hook after one never finishes", async () => {
		const calls: string[] = [];
		const plugin = partialFake<ResolvedSenlyPlugin>({
			id: "tax",
			hookTimeoutMs: 20,
			plugin: {
				id: "tax",
				hooks: {
					onCustomerCreated: async ({ customerId }: { customerId: string }) => {
						calls.push(`started:${customerId}`);
						if (customerId === "cus_hangs") await new Promise<never>(() => {});
						calls.push(`finished:${customerId}`);
					},
				},
			},
			pluginContext: {},
		});

		await queuePluginLifecycleHook([plugin], "onCustomerCreated", {
			customerId: "cus_hangs",
		});
		await queuePluginLifecycleHook([plugin], "onCustomerCreated", {
			customerId: "cus_after",
		});

		await vi.waitFor(() => expect(calls).toContain("finished:cus_after"));
		expect(calls).toEqual([
			"started:cus_hangs",
			"started:cus_after",
			"finished:cus_after",
		]);
	});

	test("ignores unrelated events and events without an object ID", async () => {
		const calls: string[] = [];
		const plugins = [resolvedPlugin(calls)];

		await queuePluginLifecycleHookForEvent(plugins, records, {
			type: EventsEnum.PRODUCT_CREATED,
			object_id: "prod_1",
		});
		await queuePluginLifecycleHookForEvent(plugins, records, {
			type: EventsEnum.CUSTOMER_CREATED,
			object_id: null,
		});
		await nextTurn();
		await nextTurn();

		expect(calls).toEqual([]);
	});

	describe("durable hook deliveries", () => {
		const customerEvent = (id: string, objectId: string) => ({
			id,
			type: EventsEnum.CUSTOMER_CREATED,
			object_id: objectId,
		});

		const commitThenCrash = async (
			plugins: ResolvedSenlyPlugin[],
			kit: StoreKit,
			event: StoredEvent,
		) => {
			kit.events.set(event.id, event);
			const adapter = partialFake<DBAdapter>({});
			adapter.transaction = async (callback) => callback(adapter);
			const stopped = vi
				.spyOn(globalThis, "setImmediate")
				.mockImplementation(() => partialFake<NodeJS.Immediate>({}));
			try {
				await runWithTransaction(adapter, () =>
					queueEvent(plugins, kit.store, event),
				);
			} finally {
				stopped.mockRestore();
			}
		};

		test("recovers benefit jobs after commit and skips superseded grants", async () => {
			const kit = createStore();
			const calls: string[] = [];
			let status: "GRANTED" | "REVOKED" = "GRANTED";
			kit.store.findBenefitGrantById = async (id) =>
				partialFake<
					NonNullable<
						Awaited<ReturnType<LifecycleRecordReader["findBenefitGrantById"]>>
					>
				>({ id, customer_id: "cus_1", benefit_id: "ben_1", status });
			kit.store.findBenefitById = async (id) =>
				partialFake<
					NonNullable<
						Awaited<ReturnType<LifecycleRecordReader["findBenefitById"]>>
					>
				>({ id, type: "CUSTOM" });
			const plugin = partialFake<ResolvedSenlyPlugin>({
				id: "telegram",
				plugin: {
					id: "telegram",
					benefitHookDelivery: "event",
					hooks: {
						onBenefitGranted: async ({
							benefitGrantId,
						}: {
							benefitGrantId: string;
						}) => {
							calls.push("grant:" + benefitGrantId);
						},
						onBenefitRevoked: async ({
							benefitGrantId,
						}: {
							benefitGrantId: string;
						}) => {
							calls.push("revoke:" + benefitGrantId);
						},
					},
				},
				pluginContext: {},
			});
			const event = {
				id: "evt_grant",
				type: EventsEnum.BENEFIT_GRANT_GRANTED,
				object_id: "bg_1",
			};
			await commitThenCrash([plugin], kit, event);
			expect(kit.deliveries).toHaveLength(1);
			await Promise.all([
				replayPluginHookDeliveries([plugin], kit.store),
				replayPluginHookDeliveries([plugin], kit.store),
			]);
			expect(calls).toEqual(["grant:bg_1"]);
			status = "REVOKED";
			await commitThenCrash([plugin], kit, { ...event, id: "evt_late" });
			await commitThenCrash([plugin], kit, {
				...event,
				id: "evt_revoke",
				type: EventsEnum.BENEFIT_GRANT_REVOKED,
			});
			await replayPluginHookDeliveries([plugin], kit.store);
			expect(calls).toEqual(["grant:bg_1", "revoke:bg_1"]);
			expect(kit.deliveries).toEqual([]);
		});

		test("records a pending delivery for each plugin when the event commits", async () => {
			const kit = createStore();
			const calls: string[] = [];

			await commitThenCrash(
				[resolvedPlugin(calls)],
				kit,
				customerEvent("evt_pending", "cus_pending"),
			);

			expect(calls).toEqual([]);
			expect(
				kit.deliveries.map(({ event_id, plugin_id, hook, status }) => ({
					event_id,
					plugin_id,
					hook,
					status,
				})),
			).toEqual([
				{
					event_id: "evt_pending",
					plugin_id: "observer",
					hook: "onCustomerCreated",
					status: PluginHookDeliveryStatus.PENDING,
				},
			]);
		});

		test("runs a hook that never started after a restart, only once, and leaves no row", async () => {
			const kit = createStore();
			const calls: string[] = [];
			await commitThenCrash(
				[resolvedPlugin(calls)],
				kit,
				customerEvent("evt_restart", "cus_restart"),
			);
			expect(calls).toEqual([]);

			const restarted = [resolvedPlugin(calls)];
			expect(await replayPluginHookDeliveries(restarted, kit.store)).toBe(1);
			expect(calls).toEqual(["customer:cus_restart"]);
			expect(kit.deliveries).toEqual([]);

			expect(await replayPluginHookDeliveries(restarted, kit.store)).toBe(0);
			expect(calls).toEqual(["customer:cus_restart"]);
		});

		test("deletes the delivery row once its hook finishes and never runs it again", async () => {
			const kit = createStore();
			const calls: string[] = [];
			const plugins = [resolvedPlugin(calls)];
			const event = customerEvent("evt_done", "cus_done");
			kit.events.set(event.id, event);

			await queueEvent(plugins, kit.store, event);
			await vi.waitFor(() => expect(calls).toEqual(["customer:cus_done"]));
			await vi.waitFor(() => expect(kit.deliveries).toEqual([]));

			expect(await replayPluginHookDeliveries(plugins, kit.store)).toBe(0);
			expect(calls).toEqual(["customer:cus_done"]);
		});

		test("keeps one failed row with the error for a hook that throws, and does not replay it", async () => {
			const kit = createStore();
			const throwing = partialFake<ResolvedSenlyPlugin>({
				id: "thrower",
				plugin: {
					id: "thrower",
					hooks: {
						onCustomerCreated: async () => {
							throw new Error("tax authority unreachable");
						},
					},
				},
				pluginContext: {},
			});
			const event = customerEvent("evt_fail", "cus_fail");
			kit.events.set(event.id, event);

			await queueEvent([throwing], kit.store, event);
			await vi.waitFor(() =>
				expect(
					kit.deliveries.map(({ status, error }) => ({ status, error })),
				).toEqual([
					{
						status: PluginHookDeliveryStatus.FAILED,
						error: "tax authority unreachable",
					},
				]),
			);

			expect(await replayPluginHookDeliveries([throwing], kit.store)).toBe(0);
		});

		test("leaves a delivery that another process claimed a moment ago", async () => {
			const kit = createStore();
			const calls: string[] = [];
			await commitThenCrash(
				[resolvedPlugin(calls)],
				kit,
				customerEvent("evt_leased", "cus_leased"),
			);
			kit.deliveries[0]!.claimed_at = new Date();

			expect(
				await replayPluginHookDeliveries([resolvedPlugin(calls)], kit.store),
			).toBe(0);
			expect(calls).toEqual([]);
		});

		test("replays a delivery whose claim has expired", async () => {
			const kit = createStore();
			const calls: string[] = [];
			await commitThenCrash(
				[resolvedPlugin(calls)],
				kit,
				customerEvent("evt_expired", "cus_expired"),
			);
			kit.deliveries[0]!.claimed_at = new Date(Date.now() - 10 * 60_000);

			expect(
				await replayPluginHookDeliveries([resolvedPlugin(calls)], kit.store),
			).toBe(1);
			expect(calls).toEqual(["customer:cus_expired"]);
		});

		test("settles a delivery as failed when its plugin no longer registers the hook", async () => {
			const kit = createStore();
			await commitThenCrash(
				[resolvedPlugin([])],
				kit,
				customerEvent("evt_removed", "cus_removed"),
			);

			await replayPluginHookDeliveries([], kit.store);

			expect(kit.deliveries[0]?.status).toBe(PluginHookDeliveryStatus.FAILED);
		});
	});
});
