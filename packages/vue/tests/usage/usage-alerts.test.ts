import { defaultUsageAlertsLabels as labels } from "@senly/billing-core";
import {
	UsageAlerts as ReactUsageAlerts,
	type UsageAlertsProps as ReactUsageAlertsProps,
} from "@senly/react";
import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import { createElement } from "react";
import { describe, expect, it, vi } from "vitest";
import { h, nextTick, reactive } from "vue";

import {
	UsageAlerts,
	type UsageAlertsProps,
	type UsageAlertsValue,
} from "../../src/components/usage";
import { expectNoAxeViolations } from "../a11y";
import { outline, renderReact, renderVue } from "./dom";

const meters = [
	{ id: "api", name: "API calls", used: 8_600, limit: 10_000, unit: "calls" },
	{ id: "sms", name: "SMS", used: 120, limit: 1_000, unit: "messages" },
	{ id: "storage", name: "Storage", used: 3, unit: "GB" },
];

const value = {
	rules: {
		api: { thresholds: [50, 80], custom: 85, stopAtLimit: true },
	},
	channels: ["email" as const],
};

function normalizeControls(host: HTMLElement) {
	for (const toggle of host.querySelectorAll<HTMLElement>(
		'[data-slot="toggle"]',
	)) {
		toggle.className = Array.from(toggle.classList).sort().join(" ");
	}
	for (const node of host.querySelectorAll(
		"[data-slot='switch'], input[type='checkbox']",
	)) {
		node.replaceWith(document.createComment("switch"));
	}
	return host;
}

async function compare(props: ReactUsageAlertsProps & UsageAlertsProps) {
	const react = await renderReact(createElement(ReactUsageAlerts, props));
	await expectNoAxeViolations(react);
	const { value: modelValue, ...rest } = props;
	const vue = await renderVue(() => h(UsageAlerts, { ...rest, modelValue }));
	await expectNoAxeViolations(vue);
	const ignore = { "senly-usage-alerts__cap-label": ["id"] };
	expect(outline(normalizeControls(vue), { ignore })).toBe(
		outline(normalizeControls(react), { ignore }),
	);
}

describe("UsageAlerts parity", () => {
	it("with rules, reached thresholds and a save footer", async () => {
		await compare({ meters, value, onSave: () => {} });
	});

	it("without channels, custom thresholds or stop-at-limit", async () => {
		await compare({
			meters,
			channels: [],
			allowCustom: false,
			allowStopAtLimit: false,
			presets: [25, 50, 100],
		});
	});

	it("no channel selected", async () => {
		await compare({
			meters,
			value: { rules: {}, channels: [] },
			onSave: () => {},
		});
	});

	it("no limited meters", async () => {
		await compare({ meters: meters.slice(2) });
	});

	it("the switch itself carries the same state", async () => {
		const react = await renderReact(
			createElement(ReactUsageAlerts, { meters, value }),
		);
		const vue = await renderVue(() =>
			h(UsageAlerts, { meters, modelValue: value }),
		);
		const state = (host: HTMLElement) =>
			Array.from(host.querySelectorAll("[data-slot='switch']"), (node) => [
				node.getAttribute("role") ?? "switch",
				node.hasAttribute("data-checked"),
				node.getAttribute("aria-checked"),
				node.closest("label")?.className,
			]);
		expect(state(vue)).toEqual(state(react));
	});
});

const emailOnly = { rules: {}, channels: ["email" as const] };

describe("UsageAlerts behaviour", () => {
	it("only notifies when the value is controlled", async () => {
		const controlled = { rules: {}, channels: ["sms" as const] };
		const wrapper = mount(UsageAlerts, {
			props: { meters, modelValue: controlled },
		});
		const chip = wrapper.findAll(".senly-usage-alerts__item button")[0]!;
		await chip.trigger("click");
		expect(chip.attributes("aria-pressed")).toBe("false");
		expect(wrapper.emitted("update:modelValue")).toEqual([
			[
				{
					rules: {
						api: { thresholds: [50], custom: null, stopAtLimit: false },
					},
					channels: ["sms"],
				},
			],
		]);
		expect(wrapper.emitted("change")).toEqual(
			wrapper.emitted("update:modelValue"),
		);
	});

	it("toggles thresholds uncontrolled", async () => {
		const wrapper = mount(UsageAlerts, { props: { meters } });
		const chip = () =>
			wrapper.findAll(".senly-usage-alerts__item")[0]!.findAll("button")[0]!;
		expect(chip().attributes("aria-pressed")).toBe("false");
		await chip().trigger("click");
		expect(chip().attributes("aria-pressed")).toBe("true");
		expect(wrapper.emitted<[UsageAlertsValue]>("change")?.at(-1)?.[0]).toEqual({
			rules: { api: { thresholds: [50], custom: null, stopAtLimit: false } },
			channels: [],
		});
	});

	it("rejects an invalid custom threshold and blocks saving", async () => {
		const wrapper = mount(UsageAlerts, {
			props: { meters, onSave: vi.fn() },
		});
		await wrapper.findAll("button")[0]!.trigger("click");
		const input = wrapper.findAll(".senly-usage-alerts__custom-input")[0]!;
		await input.setValue("abc");
		expect(input.attributes("aria-invalid")).toBe("true");
		const error = wrapper.get(".senly-usage-alerts__error");
		expect(error.text()).toBe(labels.customInvalid);
		expect(input.attributes("aria-describedby")).toBe(error.attributes("id"));
		const save = wrapper.findAll(".senly-usage-alerts__actions button")[1]!;
		expect(save.attributes("aria-disabled")).toBe("true");

		await input.setValue("90");
		expect(wrapper.find(".senly-usage-alerts__error").exists()).toBe(false);
		expect(save.attributes("aria-disabled")).toBe("false");
		const changes = wrapper.emitted<[UsageAlertsValue]>("change");
		expect(changes?.at(-1)?.[0].rules.api?.custom).toBe(90);
	});

	it("keeps an old SMS choice available until its removal is saved", async () => {
		const onSave = vi.fn();
		const wrapper = mount(UsageAlerts, {
			props: {
				meters,
				defaultValue: { rules: {}, channels: ["email", "sms"] },
				onSave,
			},
		});
		const choices = () =>
			wrapper.findAll(".senly-usage-alerts__channels button");
		const sms = choices().find((button) => button.text() === labels.sms)!;
		await sms.trigger("click");
		expect(sms.attributes("aria-pressed")).toBe("false");
		await wrapper
			.get(".senly-usage-alerts__actions button:last-child")
			.trigger("click");
		await flushPromises();
		expect(onSave).toHaveBeenCalledWith({ rules: {}, channels: ["email"] });
		expect(choices().map((button) => button.text())).toEqual([labels.email]);
	});

	it("warns and blocks saving when no channel is chosen", async () => {
		const wrapper = mount(UsageAlerts, {
			props: { meters, defaultValue: emailOnly, onSave: vi.fn() },
		});
		expect(wrapper.find(".senly-usage-alerts__warning").exists()).toBe(false);
		await wrapper.get(".senly-usage-alerts__channels button").trigger("click");

		const warning = wrapper.get(".senly-usage-alerts__warning");
		expect(warning.text()).toBe(labels.noChannel);
		const channels = wrapper.get(".senly-usage-alerts__channels [role=group]");
		expect(channels.attributes("aria-describedby")).toBe(
			warning.attributes("id"),
		);
		const save = wrapper.findAll(".senly-usage-alerts__actions button")[1]!;
		expect(save.attributes("aria-disabled")).toBe("true");
		expect(save.attributes("aria-describedby")).toBe(warning.attributes("id"));
	});

	it("saves the cleaned value, then reports saved", async () => {
		const { promise, resolve } = Promise.withResolvers<void>();
		const onSave = vi.fn(() => promise);
		const wrapper = mount(UsageAlerts, {
			props: { meters, defaultValue: emailOnly, onSave },
		});
		await wrapper
			.findAll(".senly-usage-alerts__item button")[0]!
			.trigger("click");
		const status = () => wrapper.get(".senly-usage-alerts__status");
		expect(status().attributes()).toHaveProperty("data-dirty");
		const save = wrapper.findAll(".senly-usage-alerts__actions button")[1]!;
		await save.trigger("click");
		expect(onSave).toHaveBeenCalledWith({
			rules: { api: { thresholds: [50], custom: null, stopAtLimit: false } },
			channels: ["email"],
		});
		expect(save.attributes("aria-busy")).toBe("true");
		expect(
			wrapper.get(".senly-usage-alerts__footer").attributes("data-status"),
		).toBe("saving");
		resolve();
		await flushPromises();
		expect(
			wrapper.get(".senly-usage-alerts__footer").attributes("data-status"),
		).toBe("saved");
		expect(status().attributes()).not.toHaveProperty("data-dirty");
	});

	it("reports a failed save", async () => {
		const onSave = vi.fn(() => Promise.reject(new Error("offline")));
		const wrapper = mount(UsageAlerts, {
			props: { meters, defaultValue: emailOnly, onSave },
		});
		await wrapper
			.findAll(".senly-usage-alerts__item button")[0]!
			.trigger("click");
		await wrapper
			.findAll(".senly-usage-alerts__actions button")[1]!
			.trigger("click");
		await flushPromises();
		expect(
			wrapper.get(".senly-usage-alerts__footer").attributes("data-status"),
		).toBe("error");
	});

	it("cancel restores the saved state and drops a half-typed custom value", async () => {
		const wrapper = mount(UsageAlerts, {
			props: { meters, defaultValue: value, onSave: vi.fn() },
		});
		const input = () =>
			wrapper.findAll<HTMLInputElement>(
				".senly-usage-alerts__custom-input",
			)[0]!;
		await input().setValue("abc");
		await wrapper
			.findAll(".senly-usage-alerts__item button")[0]!
			.trigger("click");
		await wrapper
			.findAll(".senly-usage-alerts__actions button")[0]!
			.trigger("click");
		expect(input().element.value).toBe("85");
		expect(wrapper.find(".senly-usage-alerts__error").exists()).toBe(false);
		expect(
			wrapper.get(".senly-usage-alerts__status").attributes(),
		).not.toHaveProperty("data-dirty");
	});

	it("treats a host-replaced v-model value as clean, but not its own echo", async () => {
		const wrapper = mount(UsageAlerts, {
			props: { meters, modelValue: value, onSave: vi.fn() },
		});
		await wrapper
			.findAll(".senly-usage-alerts__item button")[0]!
			.trigger("click");
		const echoed = wrapper
			.emitted<[UsageAlertsValue]>("update:modelValue")
			?.at(-1)?.[0];
		await wrapper.setProps({ modelValue: echoed });
		const dirty = () =>
			wrapper.get(".senly-usage-alerts__status").attributes("data-dirty");
		expect(dirty()).toBe("");
		await wrapper.setProps({
			modelValue: { rules: {}, channels: ["sms"] },
		});
		expect(dirty()).toBeUndefined();
	});

	it("toggles stop-at-limit through the switch", async () => {
		const wrapper = mount(UsageAlerts, { props: { meters } });
		await wrapper.get("[data-slot='switch']").trigger("click");
		const changes = wrapper.emitted<[UsageAlertsValue]>("change");
		expect(changes?.at(-1)?.[0].rules.api?.stopAtLimit).toBe(true);
	});
});

describe("UsageAlerts value sync", () => {
	function chip(wrapper: VueWrapper, label: string) {
		const found = wrapper
			.findAll('[aria-label="Alert thresholds for API calls"] button')
			.find((button) => button.find("span").text() === label);
		if (!found) throw new Error(`No ${label} chip`);
		return found;
	}
	const dirty = (wrapper: VueWrapper) =>
		wrapper.get(".senly-usage-alerts__status").attributes("data-dirty");
	const lastEmitted = (wrapper: VueWrapper) =>
		wrapper.emitted<[UsageAlertsValue]>("update:modelValue")?.at(-1)?.[0];

	it("keeps showing the host's value when the host ignores a change", async () => {
		const wrapper = mount(UsageAlerts, {
			props: {
				meters,
				modelValue: value,
				channels: ["email", "telegram"],
				onSave: vi.fn(),
			},
		});
		await chip(wrapper, "100%").trigger("click");
		expect(wrapper.emitted("update:modelValue")).toHaveLength(1);
		expect(chip(wrapper, "100%").attributes("aria-pressed")).toBe("false");
		const telegram = wrapper.get('button[title="Telegram"]');
		await telegram.trigger("click");
		expect(lastEmitted(wrapper)).toEqual({
			...value,
			channels: ["email", "telegram"],
		});
		expect(telegram.attributes("aria-pressed")).toBe("false");
		expect(dirty(wrapper)).toBeUndefined();
	});

	it("takes a value the host changes on the way back as the new clean state", async () => {
		const wrapper = mount(UsageAlerts, {
			props: { meters, modelValue: value, onSave: vi.fn() },
		});
		await chip(wrapper, "100%").trigger("click");
		await wrapper.setProps({
			modelValue: { ...lastEmitted(wrapper)!, channels: ["sms"] },
		});
		expect(chip(wrapper, "100%").attributes("aria-pressed")).toBe("true");
		expect(dirty(wrapper)).toBeUndefined();
	});

	it("keeps the first change unsaved when v-model starts out unset", async () => {
		const wrapper = mount(UsageAlerts, {
			props: {
				meters,
				defaultValue: value,
				onSave: vi.fn(),
				"onUpdate:modelValue": (next: UsageAlertsValue) =>
					wrapper.setProps({ modelValue: next }),
			},
		});
		await chip(wrapper, "100%").trigger("click");
		expect(wrapper.props("modelValue")).toEqual(lastEmitted(wrapper));
		expect(chip(wrapper, "100%").attributes("aria-pressed")).toBe("true");
		expect(dirty(wrapper)).toBe("");
	});

	it("resets the rows when the host changes the bound value in place", async () => {
		const model = reactive<UsageAlertsValue>({
			rules: { ...value.rules },
			channels: [...value.channels],
		});
		const wrapper = mount(UsageAlerts, {
			props: { meters, modelValue: model, onSave: vi.fn() },
		});
		const input = () =>
			wrapper.findAll<HTMLInputElement>(
				".senly-usage-alerts__custom-input",
			)[0]!;
		await input().setValue("0");
		expect(wrapper.find(".senly-usage-alerts__error").exists()).toBe(true);

		model.channels.push("sms");
		await nextTick();
		expect(wrapper.find(".senly-usage-alerts__error").exists()).toBe(false);
		expect(input().element.value).toBe("85");
	});

	it("returns to the value it started with when the host stops passing v-model", async () => {
		const wrapper = mount(UsageAlerts, {
			props: { meters, modelValue: value, onSave: vi.fn() },
		});
		await chip(wrapper, "100%").trigger("click");
		await wrapper.setProps({ modelValue: lastEmitted(wrapper) });
		await wrapper.setProps({ modelValue: undefined });
		expect(chip(wrapper, "100%").attributes("aria-pressed")).toBe("false");
	});

	it("resets the rows when the host passes v-model again after leaving it unset", async () => {
		const wrapper = mount(UsageAlerts, {
			props: { meters, modelValue: value, onSave: vi.fn() },
		});
		await wrapper.setProps({ modelValue: undefined });
		const input = () =>
			wrapper.findAll<HTMLInputElement>(
				".senly-usage-alerts__custom-input",
			)[0]!;
		await input().setValue("0");
		expect(wrapper.find(".senly-usage-alerts__error").exists()).toBe(true);

		await wrapper.setProps({ modelValue: value });
		expect(wrapper.find(".senly-usage-alerts__error").exists()).toBe(false);
		expect(input().element.value).toBe("85");
	});
});
