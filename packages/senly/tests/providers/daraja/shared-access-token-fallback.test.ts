import { createHash } from "node:crypto";

import { flushRuntimeLogs, initRuntimeLogger } from "@senly/logger";
import { subscribeToLogs } from "@senly/logger/stream";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import {
	getToken,
	invalidateToken,
	shareDarajaTokenThrough,
} from "@/core/providers/daraja/constant";
import type { RedisClient } from "@/core/types/redis";
import { initFetch } from "@/core/utils/fetch";

const CONSUMER_KEY = "fallback-consumer-key";

const refused = async (): Promise<never> => {
	throw Object.assign(new Error("connect ECONNREFUSED 127.0.0.1:6379"), {
		code: "ECONNREFUSED",
	});
};

const unreachableRedis = {
	get: refused,
	set: refused,
	setIfAbsent: refused,
	delIfValue: refused,
} as unknown as RedisClient;

beforeEach(() => {
	vi.stubEnv("DARAJA_CONSUMER_KEY", CONSUMER_KEY);
	vi.stubEnv("DARAJA_CONSUMER_SECRET", "fallback-secret");
	vi.stubEnv("DARAJA_BUSINESS_SHORT_CODE", "174379");
	vi.stubEnv("DARAJA_PASS_KEY", "pass-key");
	vi.stubGlobal(
		"fetch",
		vi.fn(async () =>
			Response.json({ access_token: "local-token", expires_in: "3599" }),
		),
	);
	initFetch({
		baseURL: "https://sandbox.safaricom.test",
		getToken,
		invalidateToken,
	});
});

afterEach(() => {
	shareDarajaTokenThrough(null);
	vi.unstubAllGlobals();
	vi.unstubAllEnvs();
});

test("a process that cannot reach Redis issues its own token and logs one warning without the key or token", async () => {
	await initRuntimeLogger("token-fallback-test", { silent: true });
	const events: Record<string, unknown>[] = [];
	const unsubscribe = subscribeToLogs((event) => {
		events.push(event as Record<string, unknown>);
	});
	shareDarajaTokenThrough(unreachableRedis);

	const token = await getToken();
	await flushRuntimeLogs();
	unsubscribe();

	expect(token).toBe("local-token");
	const warnings = events.filter(
		(event) => event.action === "daraja.token.redis_unavailable",
	);
	expect(warnings).toHaveLength(1);
	expect(warnings[0]).toMatchObject({
		level: "warn",
		outcome: "degraded",
		details: {
			error_code: "ECONNREFUSED",
			consumer_key_fingerprint: createHash("sha256")
				.update(CONSUMER_KEY)
				.digest("hex")
				.slice(0, 32),
		},
	});
	const serialized = JSON.stringify(warnings[0]);
	expect(serialized).not.toContain(CONSUMER_KEY);
	expect(serialized).not.toContain("local-token");
});
