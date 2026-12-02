import { Textarea as ReactTextarea } from "@senly/ui/react/textarea";
import { mount } from "@vue/test-utils";
import { createElement } from "react";
import { describe, expect, it } from "vitest";
import { h } from "vue";

import { Textarea } from "../../src/vue/textarea";
import { renderReact, renderVue, snapshot } from "./forms-dom";

describe("Textarea", () => {
	it("matches the React DOM", async () => {
		const props = { rows: 4, disabled: true, "aria-invalid": "true" as const };
		const react = await renderReact(createElement(ReactTextarea, props));
		const vue = await renderVue(() => h(Textarea, props));
		expect(snapshot(vue)).toEqual(snapshot(react));
	});

	it("binds v-model", async () => {
		const wrapper = mount(Textarea, { props: { modelValue: "a" } });
		expect(wrapper.get("textarea").element.value).toBe("a");
		await wrapper.get("textarea").setValue("notes");
		expect(wrapper.emitted("update:modelValue")).toEqual([["notes"]]);
	});

	it("keeps a native value without v-model", async () => {
		const host = await renderVue(() => h(Textarea, { value: "draft" }));
		expect(host.querySelector("textarea")?.value).toBe("draft");
	});
});
