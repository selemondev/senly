import { describe, expect, it } from "vitest";

import {
	defaultUsageAlertsLabels,
	limitedUsageMeters,
	parseUsageAlertCustom,
	serializeUsageAlerts,
	toggleUsageAlertChannel,
	toggleUsageAlertThreshold,
	usageAlertMeterView,
	usageAlertsFormState,
	type UsageAlertsValue,
	usageAlertStopNote,
	usageAlertsStatusText,
	usageAlertThresholdReached,
	usageAlertThresholdTone,
	withoutEmptyUsageAlertRules,
} from "../src/usage-alerts";

const format = (n: number) => `#${n}`;

describe("parseUsageAlertCustom", () => {
	it("treats blank input as unset", () => {
		expect(parseUsageAlertCustom("")).toBeNull();
		expect(parseUsageAlertCustom("   ")).toBeNull();
	});

	it("accepts whole numbers from 1 to 100, trimmed", () => {
		expect(parseUsageAlertCustom("1")).toBe(1);
		expect(parseUsageAlertCustom(" 75 ")).toBe(75);
		expect(parseUsageAlertCustom("100")).toBe(100);
		expect(parseUsageAlertCustom("007")).toBe(7);
	});

	it("rejects out-of-range and non-integer input", () => {
		expect(parseUsageAlertCustom("0")).toBeUndefined();
		expect(parseUsageAlertCustom("101")).toBeUndefined();
		expect(parseUsageAlertCustom("-5")).toBeUndefined();
		expect(parseUsageAlertCustom("5.5")).toBeUndefined();
		expect(parseUsageAlertCustom("5%")).toBeUndefined();
		expect(parseUsageAlertCustom("1e2")).toBeUndefined();
	});
});

describe("withoutEmptyUsageAlertRules", () => {
	it("drops rules with no thresholds, custom or cap and keeps the rest", () => {
		const value: UsageAlertsValue = {
			rules: {
				empty: { thresholds: [], custom: null, stopAtLimit: false },
				preset: { thresholds: [80], custom: null, stopAtLimit: false },
				custom: { thresholds: [], custom: 40, stopAtLimit: false },
				cap: { thresholds: [], custom: null, stopAtLimit: true },
			},
			channels: ["email"],
		};
		expect(Object.keys(withoutEmptyUsageAlertRules(value).rules)).toEqual([
			"preset",
			"custom",
			"cap",
		]);
		expect(withoutEmptyUsageAlertRules(value).channels).toEqual(["email"]);
	});
});

describe("serializeUsageAlerts", () => {
	it("ignores the order of rules, thresholds and channels", () => {
		const a: UsageAlertsValue = {
			rules: {
				sms: { thresholds: [100, 50], custom: null, stopAtLimit: false },
				api: { thresholds: [80], custom: 30, stopAtLimit: true },
			},
			channels: ["sms", "email"],
		};
		const b: UsageAlertsValue = {
			rules: {
				api: { thresholds: [80], custom: 30, stopAtLimit: true },
				sms: { thresholds: [50, 100], custom: null, stopAtLimit: false },
			},
			channels: ["email", "sms"],
		};
		expect(serializeUsageAlerts(a)).toBe(serializeUsageAlerts(b));
	});

	it("treats an empty rule the same as a missing rule", () => {
		expect(
			serializeUsageAlerts({
				rules: { api: { thresholds: [], custom: null, stopAtLimit: false } },
				channels: [],
			}),
		).toBe(serializeUsageAlerts({ rules: {}, channels: [] }));
	});

	it("distinguishes real differences", () => {
		const base: UsageAlertsValue = {
			rules: { api: { thresholds: [80], custom: null, stopAtLimit: false } },
			channels: ["sms"],
		};
		expect(serializeUsageAlerts(base)).not.toBe(
			serializeUsageAlerts({
				...base,
				rules: { api: { thresholds: [80], custom: null, stopAtLimit: true } },
			}),
		);
		expect(serializeUsageAlerts(base)).not.toBe(
			serializeUsageAlerts({ ...base, channels: ["email"] }),
		);
	});

	it("does not mutate the input arrays", () => {
		const value: UsageAlertsValue = {
			rules: {
				api: { thresholds: [100, 50], custom: null, stopAtLimit: false },
			},
			channels: ["sms", "email"],
		};
		serializeUsageAlerts(value);
		expect(value.rules.api?.thresholds).toEqual([100, 50]);
		expect(value.channels).toEqual(["sms", "email"]);
	});
});

describe("usageAlertsFormState", () => {
	const baseline: UsageAlertsValue = {
		rules: { api: { thresholds: [100, 50], custom: null, stopAtLimit: false } },
		channels: ["sms", "email"],
	};
	function form(current: UsageAlertsValue, saved = baseline) {
		return usageAlertsFormState({
			current,
			baseline: saved,
			channels: ["email"],
			hasMeters: true,
			hasSave: true,
			invalid: false,
			status: "saved",
		});
	}

	it("names plugin channels without changing their IDs or hiding a pending removal", () => {
		const { visibleChannels } = usageAlertsFormState({
			current: { rules: {}, channels: ["@acme/chat"] },
			baseline: { rules: {}, channels: ["@ops/priority_alerts"] },
			channels: ["whatsapp", "@acme/chat", "whatsapp"],
			labels: {
				...defaultUsageAlertsLabels,
				channelName: (id) => (id === "@acme/chat" ? "  Team chat  " : " "),
			},
			hasMeters: true,
			hasSave: true,
			invalid: false,
			status: "idle",
		});
		expect(visibleChannels).toEqual([
			{ channel: "whatsapp", label: "WhatsApp", pressed: false },
			{ channel: "@acme/chat", label: "Team chat", pressed: true },
			{
				channel: "@ops/priority_alerts",
				label: "Ops Priority Alerts",
				pressed: false,
			},
		]);
	});

	it("can mark a channel removal unsaved without reading every meter", () => {
		let reads = 0;
		const rules = {
			get api() {
				reads++;
				return { thresholds: [100, 50], custom: null, stopAtLimit: false };
			},
		};
		expect(form({ rules, channels: ["email"] }).canSave).toBe(true);
		expect(reads).toBe(0);
	});

	it("skips unchanged rules and detects added and removed meters", () => {
		let reads = 0;
		const rule = {
			get thresholds() {
				reads++;
				return [80];
			},
			custom: null,
			stopAtLimit: false,
		};
		const other = { thresholds: [], custom: 25, stopAtLimit: false };
		const previous = { ...baseline, rules: { api: rule } };
		expect(form({ ...baseline, rules: {} }).dirty).toBe(true);
		expect(
			form({ ...baseline, rules: { ...baseline.rules, constructor: other } })
				.dirty,
		).toBe(true);
		expect(
			form({ ...previous, rules: { api: rule, seats: other } }, previous).dirty,
		).toBe(true);
		expect(reads).toBe(0);
	});

	it("ignores ordering and empty rules but detects a changed threshold", () => {
		const current: UsageAlertsValue = {
			channels: ["email", "sms"],
			rules: {
				api: { thresholds: [50, 100], custom: null, stopAtLimit: false },
				unused: { thresholds: [], custom: null, stopAtLimit: false },
			},
		};
		expect(form(current).dirty).toBe(false);
		expect(
			form({
				...current,
				rules: {
					api: { thresholds: [60, 100], custom: null, stopAtLimit: false },
				},
			}).dirty,
		).toBe(true);
	});
});

describe("limitedUsageMeters", () => {
	it("keeps only meters with a positive limit", () => {
		const meters = [
			{ id: "a", name: "A", used: 1, limit: 10, unit: "x" },
			{ id: "b", name: "B", used: 1, unit: "x" },
			{ id: "c", name: "C", used: 1, limit: 0, unit: "x" },
			{ id: "d", name: "D", used: 1, limit: -5, unit: "x" },
		];
		expect(limitedUsageMeters(meters).map((meter) => meter.id)).toEqual(["a"]);
	});
});

describe("toggleUsageAlertThreshold", () => {
	it("adds a preset in ascending order", () => {
		expect(toggleUsageAlertThreshold([50, 100], 80)).toEqual([50, 80, 100]);
	});

	it("removes a preset that is on", () => {
		expect(toggleUsageAlertThreshold([50, 80, 100], 80)).toEqual([50, 100]);
	});

	it("does not mutate the input", () => {
		const thresholds = [100];
		toggleUsageAlertThreshold(thresholds, 50);
		expect(thresholds).toEqual([100]);
	});
});

describe("toggleUsageAlertChannel", () => {
	it("appends a channel that is off and removes one that is on", () => {
		expect(toggleUsageAlertChannel(["email"], "sms")).toEqual(["email", "sms"]);
		expect(toggleUsageAlertChannel(["sms", "email"], "sms")).toEqual(["email"]);
	});
});

describe("usageAlertThresholdReached", () => {
	it("is reached at or above the threshold", () => {
		expect(usageAlertThresholdReached(80, 80)).toBe(true);
		expect(usageAlertThresholdReached(79.9, 80)).toBe(false);
		expect(usageAlertThresholdReached(120, 100)).toBe(true);
	});

	it("is never reached without a threshold", () => {
		expect(usageAlertThresholdReached(100, null)).toBe(false);
	});
});

describe("usageAlertThresholdTone", () => {
	it("maps a percentage to the usage tone", () => {
		expect(usageAlertThresholdTone(50)).toBe("default");
		expect(usageAlertThresholdTone(80)).toBe("warning");
		expect(usageAlertThresholdTone(100)).toBe("critical");
	});
});

describe("usageAlertMeterView", () => {
	it("formats the meter and floors only the label percent", () => {
		const view = usageAlertMeterView(
			{ id: "api", name: "API", used: 2, limit: 3, unit: "calls" },
			format,
			defaultUsageAlertsLabels,
		);
		expect(view.percent).toBeCloseTo(66.667, 3);
		expect(view.tone).toBe("default");
		expect(view.used).toBe("#2");
		expect(view.limit).toBe("#3");
		expect(view.valueNow).toBe(2);
		expect(view.valueText).toBe("#2 of #3 calls");
		expect(view.usedLabel).toBe("66% used");
	});

	it("caps the bar and value at the limit when over", () => {
		const view = usageAlertMeterView(
			{ id: "api", name: "API", used: 150, limit: 100, unit: "calls" },
			format,
			defaultUsageAlertsLabels,
		);
		expect(view.percent).toBe(150);
		expect(view.tone).toBe("critical");
		expect(view.width).toBe("100%");
		expect(view.valueNow).toBe(100);
		expect(view.usedLabel).toBe("150% used");
	});

	it("enters the warning tone at 80%", () => {
		const view = usageAlertMeterView(
			{ id: "api", name: "API", used: 80, limit: 100, unit: "calls" },
			format,
			defaultUsageAlertsLabels,
		);
		expect(view.tone).toBe("warning");
		expect(view.width).toBe("80%");
	});

	it("clamps width and valueNow to zero when usage is negative", () => {
		const view = usageAlertMeterView(
			{ id: "api", name: "API", used: -5, limit: 100, unit: "calls" },
			format,
			defaultUsageAlertsLabels,
		);
		expect(view.width).toBe("0%");
		expect(view.valueNow).toBe(0);
		expect(view.tone).toBe("default");
	});
});

describe("usageAlertStopNote", () => {
	it("picks the note for the cap state and fills limit and unit", () => {
		expect(
			usageAlertStopNote(defaultUsageAlertsLabels, true, "1,000", "SMS"),
		).toBe("Usage stops at 1,000 SMS until the limit resets.");
		expect(
			usageAlertStopNote(defaultUsageAlertsLabels, false, "1,000", "SMS"),
		).toBe("Usage can continue past 1,000 SMS.");
	});
});

describe("usageAlertsStatusText", () => {
	it("reports the save status ahead of unsaved changes", () => {
		expect(
			usageAlertsStatusText("saving", true, defaultUsageAlertsLabels),
		).toBe("Saving…");
		expect(usageAlertsStatusText("saved", true, defaultUsageAlertsLabels)).toBe(
			"Saved",
		);
		expect(
			usageAlertsStatusText("error", false, defaultUsageAlertsLabels),
		).toBe("Could not save. Try again.");
	});

	it("shows unsaved only while idle and dirty", () => {
		expect(usageAlertsStatusText("idle", true, defaultUsageAlertsLabels)).toBe(
			"Unsaved changes",
		);
		expect(usageAlertsStatusText("idle", false, defaultUsageAlertsLabels)).toBe(
			"",
		);
	});
});
