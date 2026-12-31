import { defineEnv, defineSmsAdapter, type SmsAttempt } from "@senly/sms";
import { expect, test } from "vitest";
import * as z from "zod";

import { defineSenlyPlugin } from "@/core/plugins/types";
import {
	createTestClockApp,
	type TestClockApp,
	testClockUnavailable,
} from "@/test-support/test-clock-harness";

const integration = test.skipIf(testClockUnavailable() !== null);
const plugin = defineSenlyPlugin({ id: "notify" });

async function send(
	app: TestClockApp,
	to: string,
	idempotencyKey: string,
	expected: "completed" | "failed",
) {
	const sms = app.context.plugins.find((p) => p.id === plugin.id)?.pluginContext
		.sms;
	if (!sms) throw new Error("The notification plugin did not start.");
	const job = await sms.enqueue(
		{
			type: "benefits.ready",
			to,
			customer_id: "cus_sms",
			data: { portal_link: "https://example.test/portal" },
		},
		{ idempotencyKey },
	);
	if (!job) throw new Error("No SMS job was created.");
	const state = await app.waitFor(
		() => job.getState(),
		(state) => state === "completed" || state === "failed",
	);
	expect(state).toBe(expected);
	return job;
}

integration(
	"a direct provider distinguishes an unmatched destination from a lost response and reconciles it by callback",
	async () => {
		const baseURL = "https://merchant.example/billing/v2";
		let callback = "";
		let attempt: SmsAttempt | undefined;
		let calls = 0;
		const single = defineSmsAdapter({
			id: "local",
			config: defineEnv({}),
			options: z.strictObject({}),
			create({ callbackUrl }) {
				callback = callbackUrl;
				return {
					accountScope: "west",
					async send({ id, attemptId }) {
						calls++;
						attempt = { id, attemptId };
						return { type: "unknown" };
					},
					async verifyWebhook(request) {
						if (
							request.headers.get("x-test-report") !== "confirmed" ||
							!attempt
						)
							return null;
						return {
							...attempt,
							delivery: {
								status: "delivered",
								providerMessageId: "local-message",
							},
						};
					},
				};
			},
		});
		const app = await createTestClockApp({
			baseURL,
			sms: single({ key: "west", countries: ["US"] }),
			plugins: [plugin],
		});
		try {
			const unmatched = await send(app, "+14165550100", "no-route", "failed");
			if (!unmatched.id) throw new Error("The SMS job has no ID.");
			const failed = await app.context.internalQueues?.sms?.getJob(
				unmatched.id,
			);
			expect(failed?.failedReason).toBe(
				"No configured SMS provider serves this destination.",
			);
			expect(calls).toBe(0);

			const job = await send(app, "+14155550100", "receipt-1", "failed");
			expect(callback).toBe(baseURL + "/sms/local/west/status");
			const report = (value: string) =>
				app.senly.handler(
					new Request(callback, {
						method: "POST",
						headers: { "x-test-report": value },
					}),
				);
			expect((await report("invalid")).status).toBe(400);
			expect((await report("confirmed")).status).toBe(204);
			await job.retry("failed");
			await app.waitFor(
				() => job.getState(),
				(state) => state === "completed",
			);
			expect(calls).toBe(1);
		} finally {
			await app.teardown();
		}
	},
	120_000,
);

integration(
	"a provider list matches countries, fails over only after confirmed non-submission and keeps one message ID",
	async () => {
		const attempts: Array<SmsAttempt & { provider: string }> = [];
		let limited = true;
		const first = defineSmsAdapter({
			id: "us",
			config: defineEnv({}),
			options: z.strictObject({}),
			create() {
				return {
					accountScope: "first",
					async send({ to, id, attemptId }) {
						attempts.push({ provider: "us", id, attemptId });
						if (to === "+14155550103") {
							if (!limited)
								return {
									type: "accepted",
									providerMessageId: "recovered-" + id,
								};
							limited = false;
							return {
								type: "not_sent",
								reason: "rate_limited",
								retryAfterMs: 10,
							};
						}
						if (to === "+14155550101") return { type: "unknown" };
						if (to === "+14155550102")
							return { type: "rejected", reason: "invalid_recipient" };
						return { type: "not_sent", reason: "unavailable" };
					},
				};
			},
		});
		const fallback = defineSmsAdapter({
			id: "global",
			config: defineEnv({}),
			options: z.strictObject({}),
			create() {
				return {
					accountScope: "second",
					async send({ to, id, attemptId }) {
						attempts.push({ provider: "global", id, attemptId });
						if (to === "+14155550103")
							return {
								type: "not_sent",
								reason: "rate_limited",
								retryAfterMs: 20,
							};
						return { type: "accepted", providerMessageId: "global-" + id };
					},
				};
			},
		});
		const app = await createTestClockApp({
			sms: [first({ countries: ["US"] }), fallback({})],
			plugins: [plugin],
		});
		try {
			await send(app, "+14155550100", "fallback", "completed");
			expect(attempts.map((a) => a.provider)).toEqual(["us", "global"]);
			expect(attempts[0]?.id).toBe(attempts[1]?.id);
			expect(attempts[0]?.attemptId).not.toBe(attempts[1]?.attemptId);
			await send(app, "+14165550100", "canada", "completed");
			await send(app, "+14155550101", "lost", "failed");
			await send(app, "+14155550102", "rejected", "failed");
			await send(app, "+14155550103", "cooldown", "completed");
			expect(attempts.map((a) => a.provider)).toEqual([
				"us",
				"global",
				"global",
				"us",
				"us",
				"us",
				"global",
				"us",
			]);
		} finally {
			await app.teardown();
		}
	},
	120_000,
);
