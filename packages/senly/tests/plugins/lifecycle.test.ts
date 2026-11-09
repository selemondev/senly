import { EventsEnum } from "@senly/shared";
import { describe, expect, test, vi } from "vitest";

import { runWithTransaction } from "@/core/context";
import {
	queuePluginLifecycleHook,
	queuePluginLifecycleHookForEvent,
} from "@/core/plugins/lifecycle";
import type { LifecycleRecordReader } from "@/core/plugins/lifecycle";
import type { ResolvedSenlyPlugin } from "@/core/plugins/link";
import type { DBAdapter } from "@/core/types/db/adapter";

// SAFETY: the invoice hooks read only the invoice id and its customer_id.
const records = {
	findInvoiceById: async (id: string) => ({ id, customer_id: "cus_1" }),
	findCustomerById: async (id: string) => ({ id }),
	findRefundById: async () => null,
	findPaymentIntentById: async () => null,
} as unknown as LifecycleRecordReader;

const nextTurn = () => {
	const { promise, resolve } = Promise.withResolvers<void>();
	setImmediate(resolve);
	return promise;
};

const resolvedPlugin = (calls: string[]): ResolvedSenlyPlugin =>
	({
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
	}) as unknown as ResolvedSenlyPlugin;

describe("plugin lifecycle bridge", () => {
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
		const adapter = {} as DBAdapter;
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
});
