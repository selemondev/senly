import {
	Avatar as ReactAvatar,
	AvatarFallback as ReactAvatarFallback,
	AvatarImage as ReactAvatarImage,
} from "@senly/ui/react/avatar";
import { flushPromises, mount } from "@vue/test-utils";
import { createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createSSRApp, h, nextTick } from "vue";
import { renderToString } from "vue/server-renderer";

import { Avatar, AvatarFallback, AvatarImage } from "../../src/vue/avatar";
import { expectParity } from "./layout-harness";

afterEach(() => {
	vi.restoreAllMocks();
	vi.useRealTimers();
});

describe("Avatar", () => {
	it("matches the React DOM contract while the image is not loaded", async () => {
		await expectParity(
			createElement(
				ReactAvatar,
				{ className: "consumer" },
				createElement(ReactAvatarImage, { src: "/missing.png", alt: "" }),
				createElement(ReactAvatarFallback, null, "SL"),
			),
			() =>
				h(Avatar, { class: "consumer" }, () => [
					h(AvatarImage, { src: "/missing.png", alt: "" }),
					h(AvatarFallback, null, () => "SL"),
				]),
		);
	});

	it("waits for the fallback delay before showing it", async () => {
		vi.useFakeTimers();
		const wrapper = mount({
			render: () =>
				h(Avatar, null, () => h(AvatarFallback, { delay: 20 }, () => "SL")),
		});
		vi.advanceTimersByTime(19);
		await nextTick();
		expect(wrapper.text()).toBe("");
		vi.advanceTimersByTime(1);
		await nextTick();
		expect(wrapper.text()).toBe("SL");
	});

	it("server-renders without loading the image or starting the delay timer", async () => {
		const image = vi.spyOn(window, "Image");
		const timeout = vi.spyOn(window, "setTimeout");
		const app = createSSRApp({
			render: () =>
				h(Avatar, null, () => [
					h(AvatarImage, { src: "/avatar.png" }),
					h(AvatarFallback, { delay: 20 }, () => "SL"),
					h(AvatarFallback, null, () => "SB"),
				]),
		});
		const html = await renderToString(app);
		expect(image).not.toHaveBeenCalled();
		expect(timeout.mock.calls.map(([, ms]) => ms)).not.toContain(20);
		expect(html).toContain('data-slot="avatar-fallback"');
		expect(html).toContain("SB");
		expect(html).not.toContain("SL");
	});
});
