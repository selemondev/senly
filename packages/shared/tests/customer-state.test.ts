import { describe, expect, it } from "vitest";

import {
	type CustomerState,
	type CustomerStateBenefit,
	check,
	checkFlag,
	limit,
	toBrowserState,
} from "../src/index.js";

const paymentGrant = (id: string, granted_at: number) => ({
	id,
	granted_at,
	properties: { secret_note: "grant snapshot" },
	source: { kind: "payment" as const, payment_intent_id: `pi_${id}` },
});

const subscriptionGrant = (
	id: string,
	granted_at: number,
	current_period_end: number,
	cancel_at_period_end: boolean,
) => ({
	id,
	granted_at,
	properties: { secret_note: "grant snapshot" },
	source: {
		kind: "subscription" as const,
		subscription_id: `sub_${id}`,
		status: "ACTIVE" as const,
		current_period_end,
		cancel_at_period_end,
	},
});

const exportFlag: CustomerStateBenefit = {
	benefit_id: "ben_export",
	slug: "export",
	name: "Export",
	type: "FEATURE_FLAG",
	flag: "export",
	grants: [paymentGrant("bgr_1", 100)],
};

const exportPlusFlag: CustomerStateBenefit = {
	benefit_id: "ben_export_plus",
	slug: "export-plus",
	name: "Export plus",
	type: "FEATURE_FLAG",
	flag: "export",
	grants: [paymentGrant("bgr_2", 110)],
};

const betaFlag: CustomerStateBenefit = {
	benefit_id: "ben_beta",
	slug: "beta",
	name: "Beta",
	type: "FEATURE_FLAG",
	flag: "beta",
	grants: [paymentGrant("bgr_3", 120)],
};

const custom: CustomerStateBenefit = {
	benefit_id: "ben_custom",
	slug: "export-custom",
	name: "Export custom",
	type: "CUSTOM",
	grants: [paymentGrant("bgr_4", 130)],
};

const credits: CustomerStateBenefit = {
	benefit_id: "ben_credits",
	slug: "api-credits",
	name: "API credits",
	type: "CREDITS",
	meter_slug: "api-calls",
	units: 100,
	available: 42,
	credits: [{ grant_id: "bgr_5", remaining: 42, expires_at: null }],
	grants: [
		subscriptionGrant("bgr_5", 200, 1_000, false),
		subscriptionGrant("bgr_6", 300, 2_000, true),
		paymentGrant("bgr_7", 400),
	],
};

const licenseKeys: CustomerStateBenefit = {
	benefit_id: "ben_keys",
	slug: "pro-license",
	name: "Pro license",
	type: "LICENSE_KEYS",
	license_keys: [
		{
			id: "lk_1",
			grant_id: "bgr_8",
			display_key: "SENLY-****-1234",
			status: "GRANTED",
			expires_at: null,
		},
	],
	grants: [paymentGrant("bgr_8", 500)],
};

const files: CustomerStateBenefit = {
	benefit_id: "ben_files",
	slug: "ebook",
	name: "Ebook",
	type: "FILE_DOWNLOADS",
	files: [{ id: "file_1", filename: "guide.pdf", size: 2048 }],
	grants: [paymentGrant("bgr_9", 600)],
};

const discord: CustomerStateBenefit = {
	benefit_id: "ben_discord",
	slug: "community",
	name: "Community",
	type: "DISCORD",
	fulfillments: [{ grant_id: "bgr_10", status: "PENDING", linked: false }],
	grants: [paymentGrant("bgr_10", 700)],
};

const state: CustomerState = {
	object: "customer_state",
	customer_id: "cus_123",
	version: 7,
	generated_at: 1_800_000_000,
	benefits: [
		exportFlag,
		exportPlusFlag,
		betaFlag,
		custom,
		credits,
		licenseKeys,
		files,
		discord,
	],
	limits: [],
	usage_limits: [],
};

const deepFreeze = <T>(value: T): T => {
	if (value instanceof Object) {
		for (const child of Object.values(value)) deepFreeze(child);
		Object.freeze(value);
	}
	return value;
};

describe("check", () => {
	it("finds a slug", () => {
		expect(check(state, "api-credits")).toEqual({
			allowed: true,
			benefit: credits,
		});
	});

	it("misses", () => {
		expect(check(state, "missing")).toEqual({ allowed: false, benefit: null });
	});
});

describe("checkFlag", () => {
	it("returns every entry with the flag and ignores non-flag types", () => {
		expect(checkFlag(state, "export")).toEqual({
			allowed: true,
			benefits: [exportFlag, exportPlusFlag],
		});
	});

	it("misses", () => {
		expect(checkFlag(state, "missing")).toEqual({
			allowed: false,
			benefits: [],
		});
	});
});

describe("toBrowserState", () => {
	it("drops ids and properties", () => {
		const browser = toBrowserState(state);
		const json = JSON.stringify(browser);

		for (const key of [
			"customer_id",
			"grant_id",
			"subscription_id",
			"payment_intent_id",
			"benefit_id",
			"properties",
		]) {
			expect(json).not.toContain(`"${key}"`);
		}
		expect(json).not.toContain('"id"');
		expect(json).not.toContain("grant snapshot");

		expect(browser).toMatchObject({
			object: "customer_state",
			version: 7,
			generated_at: 1_800_000_000,
		});
		expect(browser.benefits).toEqual([
			{ slug: "export", name: "Export", type: "FEATURE_FLAG", flag: "export" },
			{
				slug: "export-plus",
				name: "Export plus",
				type: "FEATURE_FLAG",
				flag: "export",
			},
			{ slug: "beta", name: "Beta", type: "FEATURE_FLAG", flag: "beta" },
			{ slug: "export-custom", name: "Export custom", type: "CUSTOM" },
			{
				slug: "api-credits",
				name: "API credits",
				type: "CREDITS",
				credits: { meter_slug: "api-calls", units: 100, available: 42 },
				current_period_end: 2_000,
				cancel_at_period_end: true,
			},
			{
				slug: "pro-license",
				name: "Pro license",
				type: "LICENSE_KEYS",
				license_keys: [
					{
						display_key: "SENLY-****-1234",
						status: "GRANTED",
						expires_at: null,
					},
				],
			},
			{
				slug: "ebook",
				name: "Ebook",
				type: "FILE_DOWNLOADS",
				files: [{ filename: "guide.pdf", size: 2048 }],
			},
			{
				slug: "community",
				name: "Community",
				type: "DISCORD",
				delivery: [{ status: "PENDING", linked: false }],
			},
		]);
	});
});

describe("limit", () => {
	const withLimits: CustomerState = {
		...state,
		limits: [
			{
				key: "seats",
				limit: 5,
				used: 3,
				remaining: 2,
				source: { kind: "benefit", benefit_id: "ben_1" },
			},
			{
				key: "projects",
				limit: 2,
				used: 4,
				remaining: -2,
				source: {
					kind: "override",
					subscription_id: "sub_1",
					override_id: "eov_1",
				},
			},
		],
	};

	it("returns used and remaining next to the limit", () => {
		expect(limit(withLimits, "seats")).toEqual({
			limit: 5,
			used: 3,
			remaining: 2,
			source: { kind: "benefit", benefit_id: "ben_1" },
		});
	});

	it("keeps a negative remaining when used passes the limit", () => {
		expect(limit(withLimits, "projects").remaining).toBe(-2);
	});

	it("returns zeros and no source for a key without a limit", () => {
		expect(limit(withLimits, "storage")).toEqual({
			limit: 0,
			used: 0,
			remaining: 0,
			source: null,
		});
	});

	it("carries used and remaining into the browser state", () => {
		expect(toBrowserState(withLimits).limits).toEqual([
			{ key: "seats", limit: 5, used: 3, remaining: 2, overridden: false },
			{ key: "projects", limit: 2, used: 4, remaining: -2, overridden: true },
		]);
	});
});

describe("checks are pure", () => {
	it("accepts a deep-frozen state", () => {
		const frozen = deepFreeze(structuredClone(state));

		expect(() => check(frozen, "api-credits")).not.toThrow();
		expect(() => checkFlag(frozen, "export")).not.toThrow();
		expect(() => toBrowserState(frozen)).not.toThrow();
		expect(toBrowserState(frozen)).toEqual(toBrowserState(state));
	});
});
