import { setDefaultTimeout } from "bun:test";
import { randomUUID } from "node:crypto";

import { EventsEnum } from "@senly/shared";
import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
} from "vitest";

import { stripPrefix } from "@/core/db/utils";
import { replayPluginHookDeliveries } from "@/core/plugins/lifecycle";
import type { ResolvedSenlyPlugin } from "@/core/plugins/link";
import { resolveRetentionOptions, runRetentionPurge } from "@/core/retention";
import { DEFAULT_VERSION } from "@/core/utils/version";
import { partialFake } from "@/test-support/partial-fake";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

const skip = integrationUnavailableReason();
const DAY_MS = 24 * 60 * 60 * 1000;

const pluginWith = (
	id: string,
	onCustomerCreated: (event: { customerId: string }) => Promise<void>,
): ResolvedSenlyPlugin =>
	partialFake<ResolvedSenlyPlugin>({
		id,
		plugin: { id, hooks: { onCustomerCreated } },
		pluginContext: {},
	});

describe.skipIf(skip !== null)(
	"plugin hook delivery rows (real PostgreSQL)",
	() => {
		setDefaultTimeout(60_000);
		let database: TestDatabase;

		beforeAll(async () => {
			database = await createTestDatabase();
		}, 120_000);

		afterAll(async () => {
			await database?.teardown();
		});

		beforeEach(async () => {
			await database.reset();
		});

		const commitThenCrash = async (pluginId: string) => {
			const customer = await database.internalAdapter.createCustomer({
				email: `wanjiru-${randomUUID().slice(0, 8)}@example.com`,
				first_name: "Wanjiru",
			});
			const event = await database.internalAdapter.createEvent({
				type: EventsEnum.CUSTOMER_CREATED,
				data: { customer },
				object_type: "customer",
				object_id: customer.id,
				api_version: DEFAULT_VERSION,
			});
			await database.internalAdapter.createPluginHookDeliveries(event.id, [
				{ plugin_id: pluginId, hook: "onCustomerCreated" },
			]);
			return {
				customerId: stripPrefix(customer.id),
				eventId: stripPrefix(event.id),
			};
		};

		const rowsFor = async (eventId: string) =>
			(
				await database.pool.query<{
					status: string;
					error: string | null;
					created_at: Date;
				}>(
					"select status, error, created_at from plugin_hook_deliveries where event_id = $1",
					[eventId],
				)
			).rows;

		test("a hook that finishes after a restart runs once and leaves no row", async () => {
			const calls: string[] = [];
			const plugins = [
				pluginWith("acme-crm-sync", async ({ customerId }) => {
					calls.push(customerId);
				}),
			];
			const { customerId, eventId } = await commitThenCrash("acme-crm-sync");
			expect(await rowsFor(eventId)).toHaveLength(1);

			expect(
				await replayPluginHookDeliveries(plugins, database.internalAdapter),
			).toBe(1);
			expect(calls).toEqual([customerId]);
			expect(await rowsFor(eventId)).toEqual([]);

			expect(
				await replayPluginHookDeliveries(plugins, database.internalAdapter),
			).toBe(0);
			expect(calls).toEqual([customerId]);
		});

		test("a hook that throws leaves one failed row that the purge deletes only after pluginHookFailureDays", async () => {
			const plugins = [
				pluginWith("acme-analytics", async () => {
					throw new Error("CRM API returned 503 Service Unavailable");
				}),
			];
			const { eventId } = await commitThenCrash("acme-analytics");

			await replayPluginHookDeliveries(plugins, database.internalAdapter);
			const [failed, ...others] = await rowsFor(eventId);
			expect(others).toEqual([]);
			expect(failed).toMatchObject({
				status: "failed",
				error: "CRM API returned 503 Service Unavailable",
			});
			expect(
				await replayPluginHookDeliveries(plugins, database.internalAdapter),
			).toBe(0);

			const retention = resolveRetentionOptions({ pluginHookFailureDays: 30 });
			const purgeAt = (days: number) =>
				runRetentionPurge(
					{ internalAdapter: database.internalAdapter },
					{
						now: new Date(failed!.created_at.getTime() + days * DAY_MS),
						retention,
						batchSize: 100,
						maxBatches: 5,
					},
				);

			expect((await purgeAt(29)).plugin_hook_failures).toBe(0);
			expect(await rowsFor(eventId)).toHaveLength(1);

			expect((await purgeAt(31)).plugin_hook_failures).toBe(1);
			expect(await rowsFor(eventId)).toEqual([]);
		});
	},
);

describe("retention.pluginHookFailureDays", () => {
	test("defaults to 90 days and accepts a whole number of at least 1", () => {
		expect(resolveRetentionOptions(undefined).pluginHookFailureDays).toBe(90);
		expect(
			resolveRetentionOptions({ pluginHookFailureDays: 1 })
				.pluginHookFailureDays,
		).toBe(1);
		for (const invalid of [0, -5, 1.5, Number.NaN]) {
			expect(() =>
				resolveRetentionOptions({ pluginHookFailureDays: invalid }),
			).toThrow("retention.pluginHookFailureDays");
		}
	});
});
