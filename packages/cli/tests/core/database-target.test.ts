import { describe, expect, it } from "vitest";

import {
	describeTarget,
	nonLocalWarning,
	targetRows,
} from "../../src/core/database-target";

describe("describeTarget", () => {
	it("drops the password and secret query parameters from a connection string", () => {
		const target = describeTarget(
			{
				options: {
					connectionString:
						"postgres://app:s3cret@db.example.com:5432/app?sslmode=require&password=s3cret",
				},
			},
			"postgres",
			{},
			{},
		);
		expect(target.url).toBe(
			"postgres://app@db.example.com:5432/app?sslmode=require",
		);
		expect(target).toMatchObject({
			host: "db.example.com",
			name: "app",
			local: false,
			source: "the billing file",
		});
	});

	it("reads a mysql2 pool and builds the URL from its fields", () => {
		const pool = {
			pool: {
				config: {
					connectionConfig: {
						host: "127.0.0.1",
						port: 3306,
						user: "root",
						database: "shop",
						password: "s3cret",
					},
				},
			},
		};
		const target = describeTarget(pool, "mysql", {}, {});
		expect(target.url).toBe("mysql://root@127.0.0.1:3306/shop");
		expect(target.local).toBe(true);
		expect(JSON.stringify(target)).not.toContain("s3cret");
	});

	it("names the environment variable and the file that supplied the connection string", () => {
		const url = "postgres://app:pw@localhost:5432/app";
		const option = { options: { connectionString: url } };
		expect(
			describeTarget(
				option,
				"postgres",
				{ DATABASE_URL: ".env.local" },
				{ DATABASE_URL: url, OTHER_URL: url },
			).source,
		).toBe("DATABASE_URL in .env.local");
		expect(
			describeTarget(option, "postgres", {}, { POSTGRES_URL: url }).source,
		).toBe("POSTGRES_URL in the environment");
	});

	it("treats localhost, loopback and socket hosts as local and a missing host as unknown", () => {
		const local = (host: string) =>
			describeTarget({ options: { host, database: "app" } }, "postgres", {}, {})
				.local;
		expect(local("localhost")).toBe(true);
		expect(local("::1")).toBe(true);
		expect(local("/var/run/postgresql")).toBe(true);
		expect(local("10.0.0.5")).toBe(false);
		const unknown = describeTarget(
			{ query: () => undefined },
			"postgres",
			{},
			{},
		);
		expect(unknown).toMatchObject({ url: null, local: null });
		expect(nonLocalWarning(unknown, "migrate changes it.")).toBeNull();
	});
});

describe("targetRows", () => {
	it("leaves out the source row when the URL is unknown", () => {
		const target = describeTarget({}, "mysql", {}, {});
		expect(targetRows("senly.ts", "mysql", target)).toEqual([
			["Billing file", "senly.ts"],
			["Database", "mysql"],
		]);
	});
});
