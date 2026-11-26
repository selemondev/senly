import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { LEGACY_PAYMENT_JOB_TYPES } from "@senly/core";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { loadBullmq } from "../../../senly/src/queue/bullmq";
import { createQueues } from "../../../senly/src/queue/queues/queue.config";
import type { InternalQueues } from "../../../senly/src/types/queues.interface";
import type { TestRedis } from "../../../senly/tests/support/redis-harness";
import {
	createTestRedis,
	redisUnavailableReason,
} from "../../../senly/tests/support/redis-harness";
import {
	doctorDocument,
	findLegacyJobsWithIoredis,
	runChecks,
} from "../../src/commands/doctor";
import { readProjectEnv } from "../../src/core/project";

const makeProject = async (redisUrl: string): Promise<string> => {
	const dir = await mkdtemp(join(tmpdir(), "senly-doctor-legacy-"));
	await writeFile(
		join(dir, "package.json"),
		JSON.stringify({
			name: "doctor-legacy-fixture",
			dependencies: { "@senly/core": "0.0.0", ioredis: "^5.0.0" },
		}),
	);
	await writeFile(
		join(dir, ".env"),
		[
			"SENLY_WEBHOOK_SECRET=a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0c1d2e3f4a5b6c7d8e9f0a1b2",
			`REDIS_URL=${redisUrl}`,
			"",
		].join("\n"),
	);
	return dir;
};

describe("senly doctor legacy queue job check", () => {
	const dirs: string[] = [];

	afterEach(async () => {
		for (const dir of dirs.splice(0)) {
			await rm(dir, { recursive: true, force: true });
		}
	});

	it("fails the redis check while any job of an old type exists", async () => {
		const dir = await makeProject("redis://127.0.0.1:6379");
		dirs.push(dir);
		const projectEnv = await readProjectEnv(dir);

		const checks = await runChecks({
			cwd: dir,
			projectEnv,
			deps: {
				pingRedis: async () => {},
				findLegacyJobs: async () => [
					{
						id: "pay-init-pi_1",
						name: "payment:initiate:DARAJA",
						type: "payment_initiation",
						state: "waiting",
					},
				],
			},
		});

		const redis = checks.find((check) => check.id === "redis");
		expect(redis?.status).toBe("fail");
		expect(redis?.message).toContain("legacy queue job");
		expect(redis?.message).toContain("payment_initiation");
		expect(redis?.findings?.[0]?.code).toBe("legacy_queue_jobs");
		expect(doctorDocument(checks, projectEnv).outcome).toBe("failed");
	});

	it("passes the redis check once no legacy jobs remain", async () => {
		const dir = await makeProject("redis://127.0.0.1:6379");
		dirs.push(dir);
		const projectEnv = await readProjectEnv(dir);

		const checks = await runChecks({
			cwd: dir,
			projectEnv,
			deps: {
				pingRedis: async () => {},
				findLegacyJobs: async () => [],
			},
		});

		const redis = checks.find((check) => check.id === "redis");
		expect(redis?.status).toBe("pass");
	});

	it("detects legacy jobs over Upstash REST pipeline with custom queue prefix", async () => {
		const dir = await mkdtemp(join(tmpdir(), "senly-doctor-upstash-"));
		dirs.push(dir);
		await writeFile(
			join(dir, "package.json"),
			JSON.stringify({
				name: "doctor-upstash-fixture",
				dependencies: { "@senly/core": "0.0.0", "@upstash/redis": "^1.0.0" },
			}),
		);
		await writeFile(
			join(dir, ".env"),
			[
				"SENLY_WEBHOOK_SECRET=a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0c1d2e3f4a5b6c7d8e9f0a1b2",
				"REDIS_URL=rediss://default:test-token@example.upstash.io:6379",
				"UPSTASH_REDIS_REST_URL=https://example.upstash.io",
				"UPSTASH_REDIS_REST_TOKEN=test-token",
				"SENLY_QUEUE_PREFIX=custom-app",
				"",
			].join("\n"),
		);
		const projectEnv = await readProjectEnv(dir);
		const calls: Array<{ url: string; body?: string }> = [];
		const fakeFetch = async (
			input: string | URL | Request,
			init?: RequestInit,
		): Promise<Response> => {
			const url = input instanceof Request ? input.url : String(input);
			const body = init?.body ? String(init.body) : undefined;
			calls.push({ url, body });
			if (body === JSON.stringify(["PING"])) {
				return new Response(JSON.stringify({ result: "PONG" }), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				});
			}
			if (url.endsWith("/pipeline")) {
				const cmds: string[][] = JSON.parse(body ?? "[]");
				if (cmds[0]?.[0] === "LRANGE") {
					expect(cmds[0][1]).toBe("bull:custom-app-payment-process:wait");
					expect(cmds[1]?.[1]).toBe("bull:custom-app-payment-process:paused");
					return new Response(
						JSON.stringify([
							{ result: [] },
							{ result: ["pay-init-upstash-1"] },
							{ result: [] },
							{ result: [] },
							{ result: [] },
							{ result: [] },
						]),
						{ status: 200, headers: { "Content-Type": "application/json" } },
					);
				}
				return new Response(
					JSON.stringify([
						{
							result: JSON.stringify({
								type: "payment_initiation",
								data: { payment_intent_id: "pi_u1" },
							}),
						},
						{ result: "payment:initiate:DARAJA" },
					]),
					{ status: 200, headers: { "Content-Type": "application/json" } },
				);
			}
			return new Response("not found", { status: 404 });
		};

		const checks = await runChecks({
			cwd: dir,
			projectEnv,
			deps: { fetch: fakeFetch },
		});
		const redis = checks.find((check) => check.id === "redis");
		expect(redis?.status).toBe("fail");
		expect(redis?.message).toContain("payment_initiation");
		expect(calls.some((call) => call.url.endsWith("/pipeline"))).toBe(true);
	});

	it("warns instead of passing when Upstash PING succeeds but /pipeline fails", async () => {
		const dir = await mkdtemp(join(tmpdir(), "senly-doctor-upstash-err-"));
		dirs.push(dir);
		await writeFile(
			join(dir, "package.json"),
			JSON.stringify({
				name: "doctor-upstash-err-fixture",
				dependencies: { "@senly/core": "0.0.0", "@upstash/redis": "^1.0.0" },
			}),
		);
		await writeFile(
			join(dir, ".env"),
			[
				"SENLY_WEBHOOK_SECRET=a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0c1d2e3f4a5b6c7d8e9f0a1b2",
				"REDIS_URL=rediss://default:test-token@example.upstash.io:6379",
				"UPSTASH_REDIS_REST_URL=https://example.upstash.io",
				"UPSTASH_REDIS_REST_TOKEN=test-token",
				"",
			].join("\n"),
		);
		const projectEnv = await readProjectEnv(dir);
		const fakeFetch = async (
			input: string | URL | Request,
			init?: RequestInit,
		): Promise<Response> => {
			const url = input instanceof Request ? input.url : String(input);
			const body = init?.body ? String(init.body) : undefined;
			if (body === JSON.stringify(["PING"])) {
				return new Response(JSON.stringify({ result: "PONG" }), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				});
			}
			if (url.endsWith("/pipeline")) {
				return new Response("Forbidden", { status: 403 });
			}
			return new Response("not found", { status: 404 });
		};

		const checks = await runChecks({
			cwd: dir,
			projectEnv,
			deps: { fetch: fakeFetch },
		});
		const redis = checks.find((check) => check.id === "redis");
		expect(redis?.status).toBe("warn");
		expect(redis?.message).toContain("403");
		expect(redis?.findings?.[0]?.code).toBe("legacy_queue_inspection_failed");
	});
});

const skipRedis = redisUnavailableReason();

describe.skipIf(skipRedis !== null)(
	"senly doctor detects real BullMQ legacy jobs in Redis",
	() => {
		let redis: TestRedis;
		let queues: InternalQueues;
		const prefix = `senly-doc-${Math.trunc(process.hrtime()[1]).toString(36)}`;

		beforeAll(async () => {
			await loadBullmq();
			redis = await createTestRedis();
			queues = createQueues({
				connection: redis.connection,
				prefix,
			});
		}, 60_000);

		afterAll(async () => {
			await Promise.allSettled(
				Object.values(queues ?? {}).map((queue) => queue?.close()),
			);
			await redis?.teardown();
		});

		it("finds waiting and delayed legacy jobs and clears once removed", async () => {
			expect(LEGACY_PAYMENT_JOB_TYPES.has("payment_initiation")).toBe(true);
			expect(
				LEGACY_PAYMENT_JOB_TYPES.has("c2b_confirmation_verification"),
			).toBe(true);
			expect(LEGACY_PAYMENT_JOB_TYPES.has("callback")).toBe(false);
			expect(LEGACY_PAYMENT_JOB_TYPES.has("refund_result")).toBe(false);
			expect(LEGACY_PAYMENT_JOB_TYPES.has("payout_result")).toBe(false);

			const waiting = await queues.payment.add(
				"payment:initiate:DARAJA",
				{ type: "payment_initiation", data: { payment_intent_id: "pi_old_1" } },
				{ jobId: "pay-init-pi_old_1" },
			);
			const delayed = await queues.payment.add(
				"payment:stk_receipt_verify:DARAJA",
				{ type: "stk_receipt_verification", data: { attempt: 1 } },
				{ jobId: "stk-receipt-verify-old", delay: 60_000 },
			);

			const redisUrl = `redis://${redis.host}:${redis.port}`;
			const senlyPkgDir = join(import.meta.dir, "../../../senly");
			const queuePrefix = `bull:${queues.payment.name}`;
			const found = await findLegacyJobsWithIoredis({
				url: redisUrl,
				cwd: senlyPkgDir,
				timeoutMs: 5_000,
				queuePrefix,
			});
			expect(found.map((entry) => entry.type).sort()).toEqual([
				"payment_initiation",
				"stk_receipt_verification",
			]);

			const dir = await makeProject(redisUrl);
			try {
				const checks = await runChecks({
					cwd: dir,
					deps: {
						pingRedis: async () => {},
						findLegacyJobs: (input) =>
							findLegacyJobsWithIoredis({
								...input,
								cwd: senlyPkgDir,
								queuePrefix,
							}),
					},
				});
				expect(checks.find((check) => check.id === "redis")?.status).toBe(
					"fail",
				);

				await waiting.remove();
				await delayed.remove();

				const afterRemoval = await runChecks({
					cwd: dir,
					deps: {
						pingRedis: async () => {},
						findLegacyJobs: (input) =>
							findLegacyJobsWithIoredis({
								...input,
								cwd: senlyPkgDir,
								queuePrefix,
							}),
					},
				});
				expect(afterRemoval.find((check) => check.id === "redis")?.status).toBe(
					"pass",
				);

				await queues.payment.pause();
				const pausedJob = await queues.payment.add(
					"payment:initiate:DARAJA",
					{
						type: "payment_initiation",
						data: { payment_intent_id: "pi_old_paused" },
					},
					{ jobId: "pay-init-pi_old_paused" },
				);
				try {
					const pausedFound = await findLegacyJobsWithIoredis({
						url: redisUrl,
						cwd: senlyPkgDir,
						timeoutMs: 5_000,
						queuePrefix,
					});
					expect(pausedFound).toEqual([
						expect.objectContaining({
							id: "pay-init-pi_old_paused",
							type: "payment_initiation",
						}),
					]);
				} finally {
					await pausedJob.remove();
					await queues.payment.resume();
				}
			} finally {
				await rm(dir, { recursive: true, force: true });
			}
		});
	},
);
