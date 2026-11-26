import { describe, expect, test } from "vitest";

import {
	benefitCreateSchema,
	benefitListSchema,
	benefitPropertiesSchemaFor,
	benefitResponseSchema,
	benefitUpdateSchema,
	discordBenefitPropertiesSchema,
	fileDownloadsBenefitPropertiesSchema,
	githubRepositoryBenefitPropertiesSchema,
	productBenefitAttachSchema,
	slackConnectBenefitPropertiesSchema,
} from "@/core/schemas/versions/2026-11-26/api/index";

const UUID = "019f00c2-6b38-7e26-a5fa-d37dee993ab5";

describe("public benefit property schemas", () => {
	test("exports every externally fulfilled benefit schema from the API barrel", () => {
		expect(fileDownloadsBenefitPropertiesSchema.safeParse({}).success).toBe(
			true,
		);
		expect(
			discordBenefitPropertiesSchema.safeParse({ guild_id: "guild-1" }).success,
		).toBe(true);
		expect(
			githubRepositoryBenefitPropertiesSchema.safeParse({
				owner: "senly",
				repository: "billing",
			}).success,
		).toBe(true);
		expect(
			slackConnectBenefitPropertiesSchema.safeParse({
				channel_id: "channel-1",
			}).success,
		).toBe(true);
	});
});

describe("benefit create — per-type properties validation", () => {
	test("CUSTOM accepts an optional note and defaults properties to {}", () => {
		const result = benefitCreateSchema.safeParse({
			type: "CUSTOM",
			name: "Priority support",
			slug: "priority-support",
		});
		expect(result.success).toBe(true);
		if (result.success) expect(result.data.properties).toEqual({});
	});

	test("CREDITS requires meter_slug and a positive integer units", () => {
		expect(
			benefitCreateSchema.safeParse({
				type: "CREDITS",
				name: "Monthly credits",
				slug: "monthly-credits",
				properties: { meter_slug: "api_calls", units: 1000 },
			}).success,
		).toBe(true);

		expect(
			benefitCreateSchema.safeParse({
				type: "CREDITS",
				name: "Monthly credits",
				slug: "monthly-credits",
				properties: { meter_slug: "api_calls" },
			}).success,
		).toBe(false);

		expect(
			benefitCreateSchema.safeParse({
				type: "CREDITS",
				name: "Monthly credits",
				slug: "monthly-credits",
				properties: { meter_slug: "api_calls", units: 0 },
			}).success,
		).toBe(false);
	});

	test("LICENSE_KEYS validates optional prefix/limits", () => {
		expect(
			benefitCreateSchema.safeParse({
				type: "LICENSE_KEYS",
				name: "Desktop license",
				slug: "desktop-license",
				properties: { prefix: "ACME", limit_activations: 3, expires_days: 365 },
			}).success,
		).toBe(true);

		expect(
			benefitCreateSchema.safeParse({
				type: "LICENSE_KEYS",
				name: "Desktop license",
				slug: "desktop-license",
				properties: { prefix: "acme" },
			}).success,
		).toBe(false);
	});

	test("LICENSE_KEYS accepts a positive whole limit_usage and refuses others", () => {
		const parse = (limit_usage: number | string) =>
			benefitCreateSchema.safeParse({
				type: "LICENSE_KEYS",
				name: "Desktop license",
				slug: "desktop-license",
				properties: { limit_usage },
			}).success;
		expect(parse(1000)).toBe(true);
		expect(parse(0)).toBe(false);
		expect(parse(1.5)).toBe(false);
		expect(parse("1000")).toBe(false);
	});

	test("FEATURE_FLAG requires a flag string", () => {
		expect(
			benefitCreateSchema.safeParse({
				type: "FEATURE_FLAG",
				name: "Beta features",
				slug: "beta-features",
				properties: { flag: "beta_enabled" },
			}).success,
		).toBe(true);

		expect(
			benefitCreateSchema.safeParse({
				type: "FEATURE_FLAG",
				name: "Beta features",
				slug: "beta-features",
			}).success,
		).toBe(false);
	});

	test("rejects an unknown type and a malformed slug", () => {
		expect(
			benefitCreateSchema.safeParse({
				type: "WHATEVER",
				name: "x",
				slug: "x",
			}).success,
		).toBe(false);

		expect(
			benefitCreateSchema.safeParse({
				type: "CUSTOM",
				name: "x",
				slug: "Not A Slug",
			}).success,
		).toBe(false);
	});

	test("strips unknown properties keys per type (strict objects)", () => {
		expect(
			benefitCreateSchema.safeParse({
				type: "FEATURE_FLAG",
				name: "Beta",
				slug: "beta",
				properties: { flag: "beta", extra: "nope" },
			}).success,
		).toBe(false);
	});
});

describe("benefitPropertiesSchemaFor", () => {
	test("returns the matching per-type schema", () => {
		expect(
			benefitPropertiesSchemaFor("CREDITS").safeParse({
				meter_slug: "m",
				units: 5,
			}).success,
		).toBe(true);
		expect(
			benefitPropertiesSchemaFor("FEATURE_FLAG").safeParse({ flag: "f" })
				.success,
		).toBe(true);
	});
});

describe("benefit update", () => {
	test("requires at least one field", () => {
		expect(benefitUpdateSchema.safeParse({}).success).toBe(false);
	});

	test("accepts partial updates and immutable-signal fields", () => {
		expect(benefitUpdateSchema.safeParse({ active: false }).success).toBe(true);
		expect(benefitUpdateSchema.safeParse({ type: "CREDITS" }).success).toBe(
			true,
		);
		expect(benefitUpdateSchema.safeParse({ slug: "new-slug" }).success).toBe(
			true,
		);
	});
});

describe("benefit list", () => {
	test("defaults limit and rejects mutually exclusive cursors", () => {
		const parsed = benefitListSchema.safeParse({ type: "CREDITS" });
		expect(parsed.success).toBe(true);
		if (parsed.success) expect(parsed.data.limit).toBe(10);

		expect(
			benefitListSchema.safeParse({
				starting_after: `ben_${UUID}`,
				ending_before: `ben_${UUID}`,
			}).success,
		).toBe(false);
	});
});

describe("product benefit attach + response prefixes", () => {
	test("attach requires a ben_ prefixed benefit_id", () => {
		expect(
			productBenefitAttachSchema.safeParse({ benefit_id: `ben_${UUID}` })
				.success,
		).toBe(true);
		expect(
			productBenefitAttachSchema.safeParse({ benefit_id: UUID }).success,
		).toBe(false);
	});

	test("benefit response requires the ben_ prefix", () => {
		const base = {
			object: "benefit" as const,
			type: "CUSTOM" as const,
			name: "n",
			slug: "n",
			description: null,
			properties: {},
			active: true,
			metadata: null,
			created_at: 1_700_000_000,
			updated_at: null,
		};
		expect(
			benefitResponseSchema.safeParse({ ...base, id: `ben_${UUID}` }).success,
		).toBe(true);
		expect(benefitResponseSchema.safeParse({ ...base, id: UUID }).success).toBe(
			false,
		);
	});
});
