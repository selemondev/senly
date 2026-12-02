import type { VueWrapper } from "@vue/test-utils";
import { flushPromises, mount } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { h } from "vue";

import type { PanelSize } from "../../src/vue/resizable";
import {
	ResizableHandle,
	ResizablePanel,
	ResizablePanelGroup,
} from "../../src/vue/resizable";

const GROUP_WIDTH = 400;
const measure = HTMLElement.prototype.getBoundingClientRect;

beforeEach(() => {
	HTMLElement.prototype.getBoundingClientRect = function () {
		return DOMRect.fromRect({ width: GROUP_WIDTH, height: 200 });
	};
});

afterEach(() => {
	HTMLElement.prototype.getBoundingClientRect = measure;
	document.body.innerHTML = "";
});

async function render(
	left: { defaultSize?: PanelSize; minSize?: PanelSize; maxSize?: PanelSize },
	orientation: "horizontal" | "vertical" = "horizontal",
) {
	const wrapper = mount(
		{
			render: () =>
				h(ResizablePanelGroup, { orientation, class: "x" }, () => [
					h(ResizablePanel, left, () => "Left"),
					h(ResizableHandle, { withHandle: true }),
					h(ResizablePanel, null, () => "Right"),
				]),
		},
		{ attachTo: document.body },
	);
	await flushPromises();
	return wrapper;
}

function leftSize(wrapper: VueWrapper) {
	return Number(wrapper.get("[data-panel]").attributes("data-panel-size"));
}

describe("Resizable", () => {
	it("renders the group, panels and a focusable separator handle", async () => {
		const wrapper = await render({ defaultSize: "50%" });
		const group = wrapper.get('[data-slot="resizable-panel-group"]');
		expect(group.classes()).toEqual(["senly-resizable", "x"]);
		const handle = wrapper.get('[data-slot="resizable-handle"]');
		expect(handle.classes()).toContain("senly-resizable__handle");
		expect(handle.attributes()).toMatchObject({
			role: "separator",
			tabindex: "0",
		});
		expect(handle.find(".senly-resizable__grip").exists()).toBe(true);
		expect(wrapper.text()).toContain("Left");
		wrapper.unmount();
	});

	it.each([
		["a number as pixels", 100, 25],
		["a px string as pixels", "120px", 30],
		["a % string as percent", "30%", 30],
		["a unitless string as percent", "30", 30],
	] as const)("reads %s", async (_name, defaultSize, percent) => {
		const wrapper = await render({ defaultSize });
		expect(leftSize(wrapper)).toBeCloseTo(percent, 1);
		wrapper.unmount();
	});

	it("applies a pixel minimum to a percent-sized panel", async () => {
		const wrapper = await render({ defaultSize: "50%", minSize: 160 });
		const handle = wrapper.get('[data-slot="resizable-handle"]');
		await handle.trigger("focus");
		await handle.trigger("keydown", { key: "Home" });
		await flushPromises();
		expect(leftSize(wrapper)).toBeCloseTo(40, 1);
		wrapper.unmount();
	});

	it("resizes panels with the keyboard", async () => {
		const wrapper = await render({ defaultSize: "50%" });
		const handle = wrapper.get('[data-slot="resizable-handle"]');
		await handle.trigger("focus");
		await handle.trigger("keydown", { key: "ArrowRight" });
		await flushPromises();
		expect(Number(handle.attributes("aria-valuenow"))).toBeGreaterThan(50);
		wrapper.unmount();
	});
});
