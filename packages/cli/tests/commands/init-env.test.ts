import { describe, expect, it } from "vitest";

import {
	appendEnv,
	fillDatabaseUrl,
	databaseUrlPlaceholder,
	envKeys,
	providerBlocks,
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
			"SENLY_SECRET",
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

describe("appendEnv with provider blocks", () => {
	const blocks = [
		{
			title: "M-PESA",
			keys: [
				{ key: "DARAJA_CONSUMER_KEY", value: "" },
				{ key: "DARAJA_BUSINESS_SHORT_CODE", value: "174379" },
			],
		},
	];

	it("appends each provider block commented out, once", () => {
		const first = appendEnv("A=1\n", [], {}, blocks);
		expect(first.content).toBe(
			"A=1\n\n# M-PESA\n# DARAJA_CONSUMER_KEY=\n# DARAJA_BUSINESS_SHORT_CODE=174379\n",
		);
		expect(first.added).toEqual([]);
		expect(appendEnv(first.content, [], {}, blocks).content).toBe(
			first.content,
		);
	});

	it("skips a block whose variable is already set or uncommented", () => {
		const uncommented = "DARAJA_CONSUMER_KEY=ck\n";
		expect(appendEnv(uncommented, [], {}, blocks).content).toBe(uncommented);
		expect(
			appendEnv("", [], { DARAJA_BUSINESS_SHORT_CODE: "600000" }, blocks)
				.content,
		).toBe("");
	});

	it("renders a new provider with a SENLY_ setting and no template", () => {
		const blocks = providerBlocks([
			{
				key: "acquirer",
				name: "Acquirer",
				variables: [{ name: "SENLY_ACQUIRER_PROOF", secret: true }],
			},
		]);
		expect(appendEnv("", [], {}, blocks).content).toBe(
			"# Acquirer\n# SENLY_ACQUIRER_PROOF=\n",
		);
		expect(providerBlocks([])).toEqual([]);
	});

	it("includes all 10,001 settings for a provider with no template", () => {
		const variables = Array.from({ length: 10_001 }, (_, index) => ({
			name: `ACQUIRER_${index}`,
			secret: true,
		}));
		const [block] = providerBlocks([
			{ key: "acquirer", name: "Acquirer", variables },
		]);
		expect(block?.keys).toHaveLength(10_001);
		expect(block?.keys.at(-1)).toEqual({ key: "ACQUIRER_10000", value: "" });
	});

	it("includes the EVM block with local and Base variables commented out", () => {
		const evmBlock = providerBlocks().find((block) => block.title === "EVM");
		expect(evmBlock).toBeDefined();
		expect(evmBlock?.keys.map((entry) => entry.key)).toEqual([
			"SENLY_EVM_LOCAL_ADDRESS",
			"SENLY_EVM_LOCAL_RPC_URLS",
			"SENLY_BASE_ADDRESS",
			"SENLY_BASE_RPC_URLS",
			"SENLY_X402_FACILITATOR_URL",
		]);
		const rendered = appendEnv("", [], {}, providerBlocks()).content;
		expect(rendered).toContain("# EVM\n");
		expect(rendered).toMatch(/^# SENLY_EVM_LOCAL_ADDRESS=0x[0-9a-fA-F]{40}$/m);
		expect(rendered).toMatch(
			/^# SENLY_EVM_LOCAL_RPC_URLS=http:\/\/127\.0\.0\.1:8545$/m,
		);
		expect(rendered).toMatch(/^# SENLY_BASE_ADDRESS=$/m);
		expect(rendered).toMatch(/^# SENLY_BASE_RPC_URLS=$/m);
		expect(rendered).toMatch(/^# SENLY_X402_FACILITATOR_URL=$/m);
		expect(rendered).not.toMatch(/^SENLY_EVM_LOCAL_/m);
		expect(rendered).not.toMatch(/^SENLY_BASE_/m);
	});

	it("includes the Solana block with local, devnet and mainnet variables commented out", () => {
		const solanaBlock = providerBlocks().find(
			(block) => block.title === "Solana",
		);
		expect(solanaBlock?.keys.map((entry) => entry.key)).toEqual([
			"SENLY_SOLANA_LOCAL_ADDRESS",
			"SENLY_SOLANA_LOCAL_RPC_URLS",
			"SENLY_SOLANA_DEVNET_ADDRESS",
			"SENLY_SOLANA_DEVNET_RPC_URLS",
			"SENLY_SOLANA_ADDRESS",
			"SENLY_SOLANA_RPC_URLS",
		]);
		const rendered = appendEnv("", [], {}, providerBlocks()).content;
		expect(rendered).toContain("# Solana\n");
		expect(rendered).toMatch(/^# SENLY_SOLANA_ADDRESS=$/m);
		expect(rendered).toMatch(
			/^# SENLY_SOLANA_LOCAL_RPC_URLS=http:\/\/127\.0\.0\.1:8899$/m,
		);
		expect(rendered).not.toMatch(/^SENLY_SOLANA_/m);
	});

	it("includes the Tron block with Nile and mainnet variables commented out", () => {
		const tronBlock = providerBlocks().find((block) => block.title === "Tron");
		expect(tronBlock?.keys.map((entry) => entry.key)).toEqual([
			"SENLY_TRON_NILE_ADDRESS",
			"SENLY_TRON_NILE_API_KEY",
			"SENLY_TRON_ADDRESS",
			"SENLY_TRON_API_KEY",
		]);
		const rendered = appendEnv("", [], {}, providerBlocks()).content;
		expect(rendered).toContain("# Tron\n");
		expect(rendered).toMatch(/^# SENLY_TRON_ADDRESS=$/m);
		expect(rendered).not.toMatch(/^SENLY_TRON_/m);
	});
});

it("fills only a single blank database placeholder and preserves existing settings", () => {
	const url = "postgres://example/db";
	expect(fillDatabaseUrl("DATABASE_URL=\nOTHER=1\n", url)).toBe(
		"DATABASE_URL=" + url + "\nOTHER=1\n",
	);
	for (const content of [
		"DATABASE_URL=existing",
		"DATABASE_URL=\nDATABASE_URL=\n",
		"OTHER=1",
		"# DATABASE_URL=",
	]) {
		expect(fillDatabaseUrl(content, url)).toBe(content);
	}
	expect(fillDatabaseUrl("DATABASE_URL=", url + "\nOTHER=2")).toBe(
		"DATABASE_URL=",
	);
});
