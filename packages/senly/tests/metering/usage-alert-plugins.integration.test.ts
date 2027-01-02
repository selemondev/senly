import { expect, test, vi } from "vitest";

import {
	defineSenlyPlugin,
	retryUsageAlert,
	type SenlyUsageAlertNotification,
} from "@/core/plugins";
import { replayPluginHookDeliveries } from "@/core/plugins/lifecycle";
import type { UsageAlertResponse } from "@/core/schemas";
import {
	createTestClockApp,
	testClockUnavailable,
	type TestClockApp,
} from "@/test-support/test-clock-harness";

import { createMeteringKit } from "./kit";

const integration = test.skipIf(testClockUnavailable() !== null);
const channel = "@acme/chat-room";

function subscriptions(app: TestClockApp) {
	const seeds = createMeteringKit(app.database);
	return async (
		channels: string[],
		thresholds: UsageAlertResponse["thresholds"] = [
			{ type: "PERCENT", value: 80 },
		],
	) => {
		const customer = await seeds.seedCustomer();
		const meter = await seeds.seedMeter();
		const alert = await app.senly.usageAlerts.create({
			customer_id: customer.id,
			meter_id: meter.id,
			limit: 10,
			thresholds,
			channels,
		});
		return {
			customer,
			meter,
			alert,
			async record(quantity: number) {
				const result = await app.request("POST", "/meter_events", {
					external_customer_id: customer.external_id,
					event_name: meter.event_name,
					properties: { quantity },
					idempotency_key: crypto.randomUUID(),
				});
				expect(result.status, JSON.stringify(result.json)).toBe(201);
			},
		};
	};
}

integration(
	"a selected channel receives the threshold once, even if another channel fails or retries",
	async () => {
		const notices: SenlyUsageAlertNotification[] = [];
		const attempts: string[] = [];
		const unknown: string[] = [];
		let unused = 0;
		const app = await createTestClockApp({
			email: null,
			plugins: [
				defineSenlyPlugin({
					id: channel,
					usageAlert(event) {
						notices.push(event);
					},
				}),
				defineSenlyPlugin({
					id: "busy",
					usageAlert({ idempotencyKey }) {
						attempts.push(idempotencyKey);
						if (attempts.length === 1) throw retryUsageAlert(10);
					},
				}),
				defineSenlyPlugin({
					id: "disconnected",
					usageAlert({ idempotencyKey }) {
						unknown.push(idempotencyKey);
						throw new Error("private provider details");
					},
				}),
				defineSenlyPlugin({
					id: "unselected",
					usageAlert() {
						unused++;
					},
				}),
				defineSenlyPlugin({ id: "no-channel" }),
			],
		});
		try {
			const subscribe = subscriptions(app);
			const { customer, meter, alert, record } = await subscribe([
				channel,
				"busy",
				channel,
				"disconnected",
			]);
			expect(alert.channels).toEqual([channel, "busy", "disconnected"]);
			const update = await app.request("PUT", `/usage_alerts/${alert.id}`, {
				channels: ["no-channel"],
			});
			expect(update.status).toBe(400);
			expect(update.json.error).toMatchObject({
				code: "VALIDATION_ERROR",
				param: "channels",
			});
			await record(8);
			await record(1);
			await app.waitFor(
				async () => [notices.length, attempts.length, unknown.length],
				([sent, tried, failed]) => sent === 1 && tried === 2 && failed === 1,
			);
			expect(notices[0]).toMatchObject({
				customerId: customer.id,
				usageAlertId: alert.id,
				meter: { id: meter.id, name: meter.name },
				usage: 8,
				limit: 10,
				threshold: { type: "PERCENT", value: 80 },
				blocked: false,
				text: `${meter.name}: 8 of 10 units used.`,
			});
			expect(attempts[1]).toBe(attempts[0]);
			expect(
				new Set([notices[0]?.idempotencyKey, attempts[0], unknown[0]]).size,
			).toBe(3);
			expect(unused).toBe(0);
			const failures = await app.database.pool.query(
				"select plugin_id, error from plugin_hook_deliveries where status = 'failed' and plugin_id = 'disconnected'",
			);
			expect(failures.rows).toHaveLength(1);
			expect(failures.rows[0]?.error).toContain("unconfirmed");
			expect(JSON.stringify(failures.rows)).not.toContain(
				"private provider details",
			);
			const bulk = await subscribe(
				[channel],
				[
					{ type: "UNITS", value: 5 },
					{ type: "PERCENT", value: 80 },
				],
			);
			await app.senly.usageAlerts.update({
				id: bulk.alert.id,
				stop_at_limit: true,
			});
			await bulk.record(10);
			await app.waitFor(
				async () => notices.length,
				(n) => n === 4,
			);
			expect(notices.slice(1).map(({ text }) => text)).toEqual([
				`${bulk.meter.name} reached 5 units: 10 of 10 units used. Further usage is blocked until the limit resets.`,
				`${bulk.meter.name} reached 80%: 10 of 10 units used. Further usage is blocked until the limit resets.`,
				`${bulk.meter.name} reached 100%: 10 of 10 units used. Further usage is blocked until the limit resets.`,
			]);
		} finally {
			await app.teardown();
		}
	},
	120_000,
);

integration(
	"recovery keeps ordinary plugin jobs first, hides message data and respects opt-outs",
	async () => {
		const executed: string[] = [];
		const app = await createTestClockApp({
			plugins: [
				defineSenlyPlugin({
					id: channel,
					jobs: () => ({
						revokeAccess: {
							handler() {
								executed.push("revoked");
							},
						},
					}),
					usageAlert({ usageAlertId }) {
						executed.push(usageAlertId);
					},
				}),
			],
		});
		try {
			const queue = app.context.plugins.find(
				({ id }) => id === channel,
			)?.jobQueue;
			if (!queue) throw new Error("No queue for the custom channel.");
			await queue.pause();
			const subscribe = subscriptions(app);
			const first = await subscribe([channel]);
			const second = await subscribe([channel]);
			const down = vi
				.spyOn(queue, "add")
				.mockRejectedValueOnce(new Error("Queue unavailable"));
			try {
				await first.record(8);
			} finally {
				down.mockRestore();
			}
			expect(await queue.count()).toBe(0);
			await second.record(8);
			const changed = await app.request(
				"PUT",
				`/usage_alerts/${second.alert.id}`,
				{ channels: [] },
			);
			expect(changed.status).toBe(200);
			const replay = () =>
				replayPluginHookDeliveries(
					app.context.plugins,
					app.context.internalAdapter,
				);
			await Promise.all([replay(), replay()]);
			const pending = await queue.getJobs(["waiting", "prioritized"]);
			expect(pending).toHaveLength(2);
			for (const job of pending)
				expect(job.data).toEqual({ deliveryId: expect.any(String) });
			await queue.add("revokeAccess", {}, { removeOnComplete: true });
			const drained = () =>
				app.waitFor(
					() => queue.getJobCounts("active", "waiting", "prioritized"),
					(counts) => Object.values(counts).every((count) => count === 0),
				);
			await queue.resume();
			await drained();
			expect(executed).toEqual(["revoked", first.alert.id]);
			expect(await replay()).toBe(0);
			for (const job of pending)
				await queue.add(job.name, job.data, { removeOnComplete: true });
			await drained();
			expect(executed).toEqual(["revoked", first.alert.id]);
		} finally {
			await app.teardown();
		}
	},
	120_000,
);

integration(
	"recovery respects the provider retry time even when Redis loses the delayed job",
	async () => {
		const app = await createTestClockApp({
			plugins: [
				defineSenlyPlugin({
					id: channel,
					usageAlert() {
						throw retryUsageAlert(120_000);
					},
				}),
			],
		});
		try {
			const { plugins, internalAdapter } = app.context;
			const queue = plugins.find(({ id }) => id === channel)?.jobQueue;
			if (!queue) throw new Error("No queue for the custom channel.");
			const { record } = await subscriptions(app)([channel]);
			const earliest = Date.now() + 120_000;
			await record(8);
			await app.waitFor(
				() => queue.getDelayedCount(),
				(count) => count === 1,
			);
			await queue.pause();
			const [original] = await queue.getDelayed();
			if (!original) throw new Error("Missing delayed job.");
			const pending = await internalAdapter.findPendingHookDelivery(
				"usageAlert",
				channel,
			);
			if (!pending?.scheduled_for) throw new Error("Missing retry time.");
			await original.remove();
			expect(await replayPluginHookDeliveries(plugins, internalAdapter)).toBe(
				1,
			);
			const [restored] = await queue.getDelayed();
			expect(restored?.id).toBe(original.id);
			if (!restored) throw new Error("Retry lost its delay.");
			expect(pending.scheduled_for.getTime()).toBeGreaterThanOrEqual(earliest);
			expect(restored.timestamp + restored.delay).toBeGreaterThanOrEqual(
				pending.scheduled_for.getTime(),
			);
			expect(
				await internalAdapter.reserveUsageAlertDelivery(pending.id, channel),
			).toBeNull();
			expect(
				await replayPluginHookDeliveries(
					plugins,
					internalAdapter,
					new Date(Date.now() + 1000),
				),
			).toBe(0);
		} finally {
			await app.teardown();
		}
	},
	120_000,
);

integration(
	"an expired send aborts, a rejected send stops retrying, and a removed channel stops on its next attempt",
	async () => {
		const started = Promise.withResolvers<void>();
		const release = Promise.withResolvers<void>();
		const sent: string[] = [];
		const cancelled: string[] = [];
		const rejections: boolean[] = [];
		let aborted = 0;
		const app = await createTestClockApp({
			pluginHookTimeoutMs: 1500,
			plugins: [
				defineSenlyPlugin({
					id: "remove-me",
					async usageAlert({ idempotencyKey }) {
						sent.push(idempotencyKey);
						started.resolve();
						await release.promise;
						throw retryUsageAlert(10);
					},
					usageAlertCancelled(key) {
						cancelled.push(key);
					},
				}),
				defineSenlyPlugin({
					id: "limited",
					usageAlert({ finalAttempt }) {
						rejections.push(finalAttempt);
						throw retryUsageAlert(10);
					},
				}),
				defineSenlyPlugin({
					id: "offline",
					usageAlert({ signal }) {
						return new Promise<void>((resolve) => {
							signal.addEventListener(
								"abort",
								() => {
									aborted++;
									resolve();
								},
								{ once: true },
							);
						});
					},
				}),
			],
		});
		try {
			const subscribe = subscriptions(app);
			const { alert, record } = await subscribe([
				"remove-me",
				"limited",
				"offline",
			]);
			await record(8);
			await started.promise;
			const update = await app.request("PUT", `/usage_alerts/${alert.id}`, {
				channels: ["limited", "offline"],
			});
			expect(update.status).toBe(200);
			release.resolve();
			await app.waitFor(
				async () => [aborted, rejections.length, cancelled.length],
				([expired, rejected, stopped]) =>
					expired === 1 && rejected === 4 && stopped === 1,
			);
			const rows = await app.database.pool.query(
				"select plugin_id, status from plugin_hook_deliveries where hook = 'usageAlert' order by plugin_id",
			);
			expect(rows.rows).toEqual([
				{ plugin_id: "limited", status: "failed" },
				{ plugin_id: "offline", status: "failed" },
			]);
			expect(sent).toHaveLength(1);
			expect(cancelled).toEqual(sent);
			expect(rejections).toEqual([false, false, false, true]);
			expect(
				await replayPluginHookDeliveries(
					app.context.plugins,
					app.context.internalAdapter,
				),
			).toBe(0);
		} finally {
			release.resolve();
			await app.teardown();
		}
	},
	120_000,
);
