import { CopyButton as ReactCopyButton } from "@senly/ui/react/copy-button";
import { flushPromises, mount } from "@vue/test-utils";
import { createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { h } from "vue";

import { CopyButton } from "../../src/vue/copy-button";
import { expectParity } from "./layout-harness";

function stubClipboard(writeText: (text: string) => Promise<void>) {
	Object.defineProperty(navigator, "clipboard", {
		value: { writeText },
		configurable: true,
	});
}

afterEach(() => {
	vi.useRealTimers();
});

describe("CopyButton", () => {
	it.each([
		["icon only", {}, undefined],
		[
			"labelled, icon at end",
			{ iconPlacement: "end", variant: "outline", size: "sm" },
			"Copy",
		],
		["explicit label", { "aria-label": "Copy the ID" }, undefined],
	] as const)(
		"matches the React DOM contract: %s",
		async (_name, props, label) => {
			await expectParity(
				createElement(
					ReactCopyButton,
					{
						value: "cus_1",
						subject: "customer ID",
						className: "consumer",
						...props,
					},
					label,
				),
				() =>
					h(
						CopyButton,
						{
							value: "cus_1",
							subject: "customer ID",
							class: "consumer",
							...props,
						},
						label === undefined ? undefined : () => label,
					),
			);
		},
	);

	it("copies the value, then announces and marks the copy until it expires", async () => {
		const writeText = vi.fn(() => Promise.resolve());
		stubClipboard(writeText);
		vi.useFakeTimers();
		const wrapper = mount(CopyButton, {
			props: { value: () => "{}", subject: "payload" },
		});
		await wrapper.get("button").trigger("click");
		await flushPromises();
		expect(writeText).toHaveBeenCalledWith("{}");
		expect(wrapper.get("button").attributes("data-copied")).toBe("true");
		expect(wrapper.get("[role=status]").text()).toBe("Copied payload");
		vi.advanceTimersByTime(1600);
		await flushPromises();
		expect(wrapper.get("button").attributes()).not.toHaveProperty(
			"data-copied",
		);
		expect(wrapper.get("[role=status]").text()).toBe("");
	});

	it("skips the copy when a click listener prevents it", async () => {
		const writeText = vi.fn(() => Promise.resolve());
		stubClipboard(writeText);
		const wrapper = mount(CopyButton, {
			props: {
				value: "cus_1",
				subject: "customer ID",
				onClick: (event: MouseEvent) => event.preventDefault(),
			},
		});
		await wrapper.get("button").trigger("click");
		await flushPromises();
		expect(writeText).not.toHaveBeenCalled();
	});

	it("stays unmarked when the clipboard refuses", async () => {
		stubClipboard(() => Promise.reject(new Error("denied")));
		document.execCommand = () => false;
		const wrapper = mount(CopyButton, {
			props: { value: "cus_1", subject: "customer ID" },
		});
		await wrapper.get("button").trigger("click");
		await flushPromises();
		expect(wrapper.get("button").attributes()).not.toHaveProperty(
			"data-copied",
		);
		expect(wrapper.get("[role=status]").text()).toBe("");
	});
});
