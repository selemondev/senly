import { describe, expect, it } from "vitest";

import type {
	BenefitCreateInput,
	BenefitType,
} from "../../src/lanes/domain/contract";
import { DomainLaneError } from "../src/lib/domain-client";
import {
	BENEFIT_TYPE_FIELDS,
	benefitEditForm,
	benefitSlugRefusal,
	benefitUpdatePatch,
	createFormDirty,
	editFormDirty,
	emptyBenefitForm,
	validateBenefitCreate,
	visibleFields,
	withBenefitName,
	withBenefitSlug,
} from "../src/routes/benefits/benefit-form";
import type {
	BenefitEditForm,
	BenefitFormErrors,
	BenefitFormValues,
} from "../src/routes/benefits/benefit-form";
import {
	addMetadataRow,
	editMetadataRow,
} from "../src/routes/customers/write-form";

const named = (
	type: BenefitType,
	patch: Partial<BenefitFormValues> = {},
): BenefitFormValues => ({
	...withBenefitName({ ...emptyBenefitForm(), type }, "Priority support"),
	...patch,
});

const ready = (values: BenefitFormValues): BenefitCreateInput => {
	const verdict = validateBenefitCreate(values);
	if (verdict.state !== "ready") {
		throw new Error(`expected ready, got ${JSON.stringify(verdict.errors)}`);
	}
	return verdict.input;
};

const errorsOf = (values: BenefitFormValues): BenefitFormErrors => {
	const verdict = validateBenefitCreate(values);
	if (verdict.state !== "invalid") throw new Error("expected invalid");
	return verdict.errors;
};

describe("visibleFields", () => {
	it("shows each type its own property boxes and nothing else", () => {
		expect([...visibleFields("CUSTOM")]).toEqual(["note"]);
		expect([...visibleFields("CREDITS")]).toEqual([
			"meterSlug",
			"units",
			"expiresDays",
		]);
		expect([...visibleFields("LICENSE_KEYS")]).toEqual([
			"prefix",
			"limitActivations",
			"limitUsage",
			"expiresDays",
		]);
		expect([...visibleFields("FEATURE_FLAG")]).toEqual(["flag"]);
		expect([...visibleFields("FILE_DOWNLOADS")]).toEqual([]);
		expect([...visibleFields("DISCORD")]).toEqual(["guildId", "roleId"]);
		expect([...visibleFields("GITHUB_REPOSITORY")]).toEqual([
			"owner",
			"repository",
			"permission",
		]);
		expect([...visibleFields("SLACK_CONNECT")]).toEqual(["channelId"]);
	});
});

describe("the slug box", () => {
	it("fills a kebab-case slug from the name", () => {
		expect(withBenefitName(emptyBenefitForm(), "Priority support").slug).toBe(
			"priority-support",
		);
		expect(withBenefitName(emptyBenefitForm(), "  Café — VIP!! ").slug).toBe(
			"cafe-vip",
		);
	});

	it("stops following the name once edited, and follows again once cleared", () => {
		const typed = withBenefitSlug(named("CUSTOM"), "vip");
		expect(withBenefitName(typed, "Gold support").slug).toBe("vip");
		const cleared = withBenefitSlug(typed, "");
		expect(withBenefitName(cleared, "Gold support").slug).toBe("gold-support");
	});
});

describe("validateBenefitCreate: one body per type", () => {
	const base = { name: "Priority support", slug: "priority-support" };

	it("sends a custom benefit's note trimmed, and an empty note not at all", () => {
		expect(ready(named("CUSTOM", { note: "  Reply within a day  " }))).toEqual({
			...base,
			type: "CUSTOM",
			properties: { note: "Reply within a day" },
		});
		expect(ready(named("CUSTOM"))).toEqual({
			...base,
			type: "CUSTOM",
			properties: {},
		});
	});

	it("sends credits as the meter slug and a whole number of units", () => {
		expect(
			ready(named("CREDITS", { meterSlug: "api-calls", units: "1000" })),
		).toEqual({
			...base,
			type: "CREDITS",
			properties: { meter_slug: "api-calls", units: 1000 },
		});
	});

	it("sends license key settings as numbers and leaves blank ones out", () => {
		expect(
			ready(
				named("LICENSE_KEYS", {
					prefix: "PRO",
					limitActivations: "3",
					limitUsage: "1000",
					expiresDays: " ",
				}),
			),
		).toEqual({
			...base,
			type: "LICENSE_KEYS",
			properties: { prefix: "PRO", limit_activations: 3, limit_usage: 1000 },
		});
	});

	it("sends a feature flag", () => {
		expect(
			ready(named("FEATURE_FLAG", { flag: " advanced-reports " })),
		).toEqual({
			...base,
			type: "FEATURE_FLAG",
			properties: { flag: "advanced-reports" },
		});
	});

	it("sends file downloads with no properties", () => {
		expect(ready(named("FILE_DOWNLOADS"))).toEqual({
			...base,
			type: "FILE_DOWNLOADS",
			properties: {},
		});
	});

	it("sends a Discord server with or without a role", () => {
		expect(ready(named("DISCORD", { guildId: "1234" }))).toEqual({
			...base,
			type: "DISCORD",
			properties: { guild_id: "1234" },
		});
		expect(ready(named("DISCORD", { guildId: "1234", roleId: "99" }))).toEqual({
			...base,
			type: "DISCORD",
			properties: { guild_id: "1234", role_id: "99" },
		});
	});

	it("sends a GitHub repository with its permission only when one is chosen", () => {
		expect(
			ready(
				named("GITHUB_REPOSITORY", {
					owner: "acme",
					repository: "sdk",
					permission: "push",
				}),
			),
		).toEqual({
			...base,
			type: "GITHUB_REPOSITORY",
			properties: { owner: "acme", repository: "sdk", permission: "push" },
		});
		expect(
			ready(named("GITHUB_REPOSITORY", { owner: "acme", repository: "sdk" })),
		).toEqual({
			...base,
			type: "GITHUB_REPOSITORY",
			properties: { owner: "acme", repository: "sdk" },
		});
	});

	it("sends a Slack channel", () => {
		expect(ready(named("SLACK_CONNECT", { channelId: "C0123" }))).toEqual({
			...base,
			type: "SLACK_CONNECT",
			properties: { channel_id: "C0123" },
		});
	});

	it("sends the description trimmed and the metadata as a map", () => {
		const rows = editMetadataRow(addMetadataRow([]), "0", {
			key: "tier",
			value: "gold",
		});
		expect(
			ready(
				named("FEATURE_FLAG", {
					flag: "beta",
					description: "  Early access  ",
					metadata: rows,
				}),
			),
		).toEqual({
			...base,
			type: "FEATURE_FLAG",
			description: "Early access",
			properties: { flag: "beta" },
			metadata: { tier: "gold" },
		});
	});
});

describe("validateBenefitCreate: hidden fields", () => {
	it("never sends a box another type showed, but keeps its text for switching back", () => {
		const filled = named("CUSTOM", {
			note: "Typed before switching",
			flag: "beta",
			guildId: "1234",
			units: "5",
		});
		const credits = { ...filled, type: "CREDITS" as const, meterSlug: "api" };
		expect(ready(credits)).toEqual({
			name: "Priority support",
			slug: "priority-support",
			type: "CREDITS",
			properties: { meter_slug: "api", units: 5 },
		});
		expect(ready({ ...credits, type: "CUSTOM" })).toEqual({
			name: "Priority support",
			slug: "priority-support",
			type: "CUSTOM",
			properties: { note: "Typed before switching" },
		});
	});

	it("does not refuse a hidden box's invalid text", () => {
		expect(
			validateBenefitCreate(
				named("FEATURE_FLAG", { flag: "beta", prefix: "lower", units: "x" }),
			).state,
		).toBe("ready");
	});
});

describe("validateBenefitCreate: SDK refusals", () => {
	it("asks for the name and slug of an empty form", () => {
		expect(errorsOf(emptyBenefitForm())).toEqual({
			name: "Enter a name",
			slug: "Enter a slug",
		});
	});

	it("words the SDK's slug and prefix rules", () => {
		expect(errorsOf(withBenefitSlug(named("CUSTOM"), "Bad Slug")).slug).toBe(
			"Use lowercase letters and digits joined by single hyphens, like priority-support",
		);
		expect(errorsOf(named("LICENSE_KEYS", { prefix: "pro" })).prefix).toBe(
			"Use up to 20 uppercase letters and digits, like PRO",
		);
	});

	it("names the SDK's length limits", () => {
		expect(errorsOf(named("CUSTOM", { name: "a".repeat(256) })).name).toBe(
			"Shorten the name to 255 characters or fewer",
		);
		expect(
			errorsOf(named("CUSTOM", { description: "a".repeat(2001) })).description,
		).toBe("Shorten the description to 2,000 characters or fewer");
		expect(errorsOf(named("CUSTOM", { note: "a".repeat(1001) })).note).toBe(
			"Shorten the note to 1,000 characters or fewer",
		);
		expect(
			errorsOf(named("LICENSE_KEYS", { prefix: "A".repeat(21) })).prefix,
		).toBe("Shorten the prefix to 20 characters or fewer");
	});

	it("asks for each required property of the type", () => {
		expect(errorsOf(named("CREDITS"))).toEqual({
			meterSlug: "Choose a meter",
			units: "Enter how many units each customer gets",
		});
		expect(errorsOf(named("GITHUB_REPOSITORY"))).toEqual({
			owner: "Choose a repository",
			repository: "Choose a repository",
		});
		expect(errorsOf(named("DISCORD")).guildId).toBe(
			"Enter the Discord server ID",
		);
		expect(errorsOf(named("SLACK_CONNECT")).channelId).toBe(
			"Enter the Slack channel ID",
		);
		expect(errorsOf(named("FEATURE_FLAG")).flag).toBe(
			"Enter the flag the app checks",
		);
	});

	it("refuses units and limits that are not whole numbers of 1 or more", () => {
		for (const units of ["0", "1.5", "1e2", "0x10", "+2"]) {
			expect(
				errorsOf(named("CREDITS", { meterSlug: "api", units })).units,
			).toBe("Enter a whole number of units, 1 or more");
		}
		expect(
			errorsOf(named("LICENSE_KEYS", { expiresDays: "0" })).expiresDays,
		).toBe("Enter a whole number of days, 1 or more, or leave it empty");
	});

	it("blames a duplicate metadata key on its row", () => {
		const first = editMetadataRow(addMetadataRow([]), "0", {
			key: "tier",
			value: "gold",
		});
		const rows = editMetadataRow(addMetadataRow(first), "1", {
			key: "tier",
			value: "silver",
		});
		expect(errorsOf(named("CUSTOM", { metadata: rows })).metadataRows).toEqual({
			"1": 'The key "tier" is already set above. Rename it, or remove this row.',
		});
	});
});

describe("benefitUpdatePatch", () => {
	const stored = {
		type: "CREDITS" as const,
		name: "API credits",
		slug: "api-credits",
		description: "Monthly credits",
		properties: { meter_slug: "api-calls", units: 500 },
		metadata: { tier: "pro" },
	};

	const edited = (patch: Partial<BenefitFormValues>): BenefitEditForm => {
		const form = benefitEditForm(stored);
		return { ...form, values: { ...form.values, ...patch } };
	};

	it("sends nothing for an untouched form", () => {
		expect(benefitUpdatePatch(benefitEditForm(stored))).toEqual({
			state: "unchanged",
		});
		expect(editFormDirty(benefitEditForm(stored))).toBe(false);
	});

	it("sends a changed property with the rest of the bag", () => {
		const form = edited({ units: "750" });
		expect(editFormDirty(form)).toBe(true);
		expect(benefitUpdatePatch(form)).toEqual({
			state: "ready",
			input: { properties: { meter_slug: "api-calls", units: 750 } },
		});
	});

	it("sends a cleared description as null and a new name trimmed", () => {
		expect(
			benefitUpdatePatch(edited({ description: " ", name: " API units " })),
		).toEqual({
			state: "ready",
			input: { name: "API units", description: null },
		});
	});

	it("sends changed metadata whole", () => {
		const form = benefitEditForm(stored);
		const metadata = addMetadataRow(form.values.metadata);
		const rows = editMetadataRow(metadata, "1", { key: "plan", value: "2" });
		expect(benefitUpdatePatch(edited({ metadata: rows }))).toEqual({
			state: "ready",
			input: { metadata: { tier: "pro", plan: 2 } },
		});
	});

	it("refuses what the SDK refuses, worded for the box", () => {
		expect(benefitUpdatePatch(edited({ name: "", units: "0" }))).toEqual({
			state: "invalid",
			errors: {
				name: "Enter a name",
				units: "Enter a whole number of units, 1 or more",
			},
		});
	});

	it("never blames the fixed slug, even one the SDK would now refuse", () => {
		const legacy = { ...stored, slug: "Legacy_Slug" };
		const form = benefitEditForm(legacy);
		expect(
			benefitUpdatePatch({
				...form,
				values: { ...form.values, name: "Legacy credits" },
			}),
		).toEqual({ state: "ready", input: { name: "Legacy credits" } });
	});

	it("does not refuse a rename over a stored property the SDK would now refuse", () => {
		const legacy = {
			...stored,
			properties: { meter_slug: "api-calls", units: 0 },
		};
		const form = benefitEditForm(legacy);
		expect(
			benefitUpdatePatch({
				...form,
				values: { ...form.values, name: "Legacy credits" },
			}),
		).toEqual({ state: "ready", input: { name: "Legacy credits" } });
		expect(
			benefitUpdatePatch({
				...form,
				values: { ...form.values, meterSlug: "api-units" },
			}),
		).toEqual({
			state: "invalid",
			errors: { units: "Enter a whole number of units, 1 or more" },
		});
	});
});

describe("createFormDirty", () => {
	it("ignores the type alone and counts any typed text", () => {
		expect(createFormDirty({ ...emptyBenefitForm(), type: "CREDITS" })).toBe(
			false,
		);
		expect(createFormDirty(named("CUSTOM"))).toBe(true);
		expect(createFormDirty({ ...emptyBenefitForm(), units: "3" })).toBe(true);
	});
});

describe("benefitSlugRefusal", () => {
	it("puts only the slug conflict beside the slug box", () => {
		const conflict = new DomainLaneError(
			"invalid_input",
			"Another benefit already uses this slug.",
			400,
		);
		expect(benefitSlugRefusal(conflict)).toBe(
			"Another benefit already uses this slug.",
		);
		expect(
			benefitSlugRefusal(
				new DomainLaneError(
					"invalid_input",
					"This product already includes this benefit.",
					400,
				),
			),
		).toBeUndefined();
		expect(benefitSlugRefusal(null)).toBeUndefined();
	});
});

describe("BENEFIT_TYPE_FIELDS", () => {
	it("covers every benefit type", () => {
		expect(Object.keys(BENEFIT_TYPE_FIELDS).sort()).toEqual(
			[
				"CREDITS",
				"CUSTOM",
				"DISCORD",
				"FEATURE_FLAG",
				"FILE_DOWNLOADS",
				"GITHUB_REPOSITORY",
				"LICENSE_KEYS",
				"LIMIT",
				"SLACK_CONNECT",
			].sort(),
		);
	});
});
