import { describe, expect, it } from "vitest";

import {
	appendEnv,
	databaseUrlPlaceholder,
	envKeys,
} from "../../src/commands/init/env";
import type { DatabaseId, RedisId } from "../../src/commands/init/stack";

const keys = (redis: RedisId, database: DatabaseId = "postgres") =>
	envKeys({
		answers: { databaseUrl: "postgres://x" },
		tunnel: false,
		database,
		redis,
		appUrl: null,
	});

const valueOf = (redis: RedisId) =>
	Object.fromEntries(keys(redis).map(({ key, value }) => [key, value]));

describe("envKeys", () => {
	it("writes a local REDIS_URL for ioredis", () => {
		const env = valueOf("ioredis");
		expect(env.REDIS_URL).toBe("redis://localhost:6379");
		expect(env).not.toHaveProperty("UPSTASH_REDIS_REST_URL");
		expect(env).not.toHaveProperty("UPSTASH_REDIS_REST_TOKEN");
		expect(keys("ioredis").map(({ key }) => key)).toEqual([
			"DATABASE_URL",
			"REDIS_URL",
			"SENLY_WEBHOOK_SECRET",
			"DARAJA_CONSUMER_KEY",
			"DARAJA_CONSUMER_SECRET",
			"DARAJA_BUSINESS_SHORT_CODE",
			"DARAJA_PASS_KEY",
		]);
	});

	it("leaves the Upstash keys empty and writes no localhost REDIS_URL", () => {
		const list = keys("upstash");
		expect(list.slice(0, 4)).toEqual([
			{ key: "DATABASE_URL", value: "postgres://x" },
			{ key: "UPSTASH_REDIS_REST_URL", value: "" },
			{ key: "UPSTASH_REDIS_REST_TOKEN", value: "" },
			{ key: "REDIS_URL", value: "" },
		]);
		expect(list.map(({ value }) => value)).not.toContain(
			"redis://localhost:6379",
		);
	});

	it("adds no keys for the database beyond DATABASE_URL", () => {
		const names = (database: DatabaseId) =>
			keys("ioredis", database).map(({ key }) => key);
		expect(names("mysql")).toEqual(names("postgres"));
	});
});

describe("databaseUrlPlaceholder", () => {
	it("gives a local URL per database", () => {
		expect(databaseUrlPlaceholder("postgres")).toBe(
			"postgres://localhost:5432/app",
		);
		expect(databaseUrlPlaceholder("mysql")).toBe(
			"mysql://root@localhost:3306/app",
		);
	});
});

describe("appendEnv with Upstash keys", () => {
	it("never overwrites a value that is already set", () => {
		const before =
			"REDIS_URL=rediss://default:pw@eu.upstash.io:6379\nUPSTASH_REDIS_REST_TOKEN=tok\n";
		const result = appendEnv(before, keys("upstash"), {
			UPSTASH_REDIS_REST_URL: "https://eu.upstash.io",
		});
		expect(result.content.startsWith(before)).toBe(true);
		expect(result.content).not.toMatch(/^REDIS_URL=$/m);
		expect(result.content).not.toMatch(/^UPSTASH_REDIS_REST_TOKEN=$/m);
		expect(result.content).not.toMatch(/^UPSTASH_REDIS_REST_URL=/m);
		expect(result.added).not.toContain("REDIS_URL");
		expect(result.added).not.toContain("UPSTASH_REDIS_REST_URL");
		expect(result.added).not.toContain("UPSTASH_REDIS_REST_TOKEN");
		expect(result.empty).not.toContain("REDIS_URL");
	});
});
