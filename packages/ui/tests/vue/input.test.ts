import { mount } from "@vue/test-utils";
import { describe, expect, it } from "vitest";
import { h } from "vue";

import { Input } from "../../src/vue/input";
import { InputGroupInput } from "../../src/vue/input-group";
import { renderVue } from "./forms-dom";

describe("Input", () => {
	it("keeps a native value without v-model", async () => {
		const host = await renderVue(() =>
			h("div", [h(Input, { value: "x" }), h(InputGroupInput, { value: "y" })]),
		);
		expect(
			Array.from(host.querySelectorAll("input"), (input) => input.value),
		).toEqual(["x", "y"]);
	});

	it("binds v-model", async () => {
		const wrapper = mount(Input, { props: { modelValue: "a" } });
		expect(wrapper.get("input").element.value).toBe("a");
		await wrapper.get("input").setValue("b");
		expect(wrapper.emitted("update:modelValue")?.at(-1)).toEqual(["b"]);
	});
});
