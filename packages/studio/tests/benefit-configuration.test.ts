import { describe, expect, it } from "vitest";

import { benefitConfiguration } from "../src/lanes/domain/read";

describe("benefitConfiguration", () => {
	it.each([
		["CUSTOM", { note: "Reply within 4 hours" }, "Reply within 4 hours"],
		["CREDITS", { meter_slug: "sms", units: 500 }, "500 credits on sms"],
		[
			"LICENSE_KEYS",
			{ prefix: "PRO", limit_activations: 3, expires_days: 30 },
			"Prefix PRO · 3 activations · Expires after 30 days",
		],
		["FEATURE_FLAG", { flag: "beta" }, "beta"],
		["DISCORD", { guild_id: "123", role_id: "9" }, "Server 123 · Role 9"],
		[
			"GITHUB_REPOSITORY",
			{ owner: "senly", repository: "app", permission: "pull" },
			"senly/app · pull",
		],
		["SLACK_CONNECT", { channel_id: "C1" }, "C1"],
		["LIMIT", { key: "seats", limit: 5 }, "seats: 5"],
	])("summarises %s", (type, properties, expected) => {
		expect(benefitConfiguration(type, properties)).toBe(expected);
	});

	it("answers null when the type carries nothing to show", () => {
		expect(benefitConfiguration("FILE_DOWNLOADS", {})).toBeNull();
		expect(benefitConfiguration("CREDITS", {})).toBeNull();
		expect(benefitConfiguration("CUSTOM", null)).toBeNull();
	});
});
