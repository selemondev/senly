import { describe, expect, it } from "vitest";

import {
	detectDatabase,
	detectRedis,
} from "../../src/commands/init/detect-stack";

describe("detectDatabase", () => {
	it.each(["pg", "postgres", "@neondatabase/serverless"])(
		"reads %s as postgres",
		(name) => {
			expect(detectDatabase({ dependencies: { [name]: "^1.0.0" } })).toBe(
				"postgres",
			);
		},
	);

	it("reads mysql2 as mysql", () => {
		expect(detectDatabase({ dependencies: { mysql2: "^3.0.0" } })).toBe(
			"mysql",
		);
	});

	it("trusts the driver over the URL when only one driver is installed", () => {
		expect(
			detectDatabase({
				dependencies: { mysql2: "^3.0.0" },
				databaseUrl: "postgres://localhost/app",
			}),
		).toBe("mysql");
	});

	it.each([
		["postgres://localhost/app", "postgres"],
		["postgresql://localhost/app", "postgres"],
		["mysql://localhost/app", "mysql"],
	])(
		"falls back to the URL %s when no driver is installed",
		(databaseUrl, expected) => {
			expect(detectDatabase({ dependencies: {}, databaseUrl })).toBe(expected);
		},
	);

	it("falls back to the URL when both drivers are installed", () => {
		const dependencies = { pg: "^8.0.0", mysql2: "^3.0.0" };
		expect(
			detectDatabase({ dependencies, databaseUrl: "mysql://localhost/app" }),
		).toBe("mysql");
		expect(
			detectDatabase({
				dependencies,
				databaseUrl: "postgresql://localhost/app",
			}),
		).toBe("postgres");
	});

	it("returns null when both drivers are installed and there is no URL", () => {
		expect(
			detectDatabase({ dependencies: { pg: "^8.0.0", mysql2: "^3.0.0" } }),
		).toBeNull();
	});

	it("returns null with no driver and no URL", () => {
		expect(detectDatabase({ dependencies: {} })).toBeNull();
	});

	it("returns null for an unknown URL scheme", () => {
		expect(
			detectDatabase({ dependencies: {}, databaseUrl: "sqlite://./app.db" }),
		).toBeNull();
	});
});

describe("detectRedis", () => {
	it("reads @upstash/redis as upstash", () => {
		expect(detectRedis({ "@upstash/redis": "^1.0.0" })).toBe("upstash");
	});

	it("reads ioredis as ioredis", () => {
		expect(detectRedis({ ioredis: "^5.0.0" })).toBe("ioredis");
	});

	it("reads an Upstash setup, which also installs ioredis, as upstash", () => {
		expect(detectRedis({ ioredis: "^5.0.0", "@upstash/redis": "^1.0.0" })).toBe(
			"upstash",
		);
	});

	it("returns null when neither is installed", () => {
		expect(detectRedis({ redis: "^4.0.0" })).toBeNull();
	});
});
