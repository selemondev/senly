import {
	UsageMeters as ReactUsageMeters,
	type UsageMetersProps as ReactUsageMetersProps,
} from "@senly/react";
import { mount } from "@vue/test-utils";
import { createElement } from "react";
import { describe, expect, it, vi } from "vitest";
import { h } from "vue";

import { UsageMeters, type UsageMetersProps } from "../../src/components/usage";
import { expectSameDom } from "./dom";

const meters = [
	{
		id: "api",
		name: "API calls",
		used: 9_200,
		limit: 10_000,
		unit: "calls",
		resetsOn: "Jul 1",
	},
	{
		id: "seats",
		name: "Seats",
		used: 3,
		limit: 10,
		unit: "seats",
		resetsOn: "Jul 1",
	},
	{ id: "storage", name: "Storage", used: 12, unit: "GB", resetsOn: "Jul 1" },
];

const mixedResets = [
	{
		id: "api",
		name: "API calls",
		used: 10_500,
		limit: 10_000,
		unit: "calls",
		resetsOn: "Jul 1",
	},
	{ id: "storage", name: "Storage", used: 12, unit: "GB", resetsOn: "Jul 5" },
];

const compare = (props: ReactUsageMetersProps & UsageMetersProps) =>
	expectSameDom(createElement(ReactUsageMeters, props), () =>
		h(UsageMeters, props),
	);

describe("UsageMeters parity", () => {
	it("near a limit with an upgrade handler and a shared reset date", async () => {
		await compare({ meters, period: "June 2026", onUpgrade: () => {} });
	});

	it("per-meter reset dates and a custom formatter", async () => {
		await compare({
			meters: mixedResets,
			formatNumber: (n: number) => `${n}!`,
		});
	});

	it("empty", async () => {
		await compare({ meters: [], title: "Quota", emptyLabel: "Nothing yet" });
	});
});

describe("UsageMeters behaviour", () => {
	it("shows the upgrade button only when a listener is bound, and emits upgrade", async () => {
		const without = mount(UsageMeters, { props: { meters } });
		expect(without.find("button").exists()).toBe(false);

		const onUpgrade = vi.fn();
		const withListener = mount(UsageMeters, { props: { meters, onUpgrade } });
		await withListener.get("button").trigger("click");
		expect(onUpgrade).toHaveBeenCalledOnce();
	});

	it("hides the upgrade prompt when no meter is near its limit", () => {
		const wrapper = mount(UsageMeters, {
			props: { meters: [meters[1]!], onUpgrade: () => {} },
		});
		expect(wrapper.find(".senly-usage-meters__hint").exists()).toBe(false);
		expect(wrapper.get(".senly-usage-meters__resets").text()).toBe(
			"Usage resets on Jul 1",
		);
	});
});
