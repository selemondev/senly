import * as React from "@senly/ui/react/avatar";
import { render, screen } from "@testing-library/svelte";
import { createElement as h } from "react";
import { tick } from "svelte";
import { afterEach, describe, expect, it, vi } from "vitest";

import AvatarFixture from "./fixtures/avatar-fixture.svelte";
import { cleanupReact, renderReact, snapshot } from "./layout-contract.js";

afterEach(cleanupReact);

class LoadingImage {
	onload: (() => void) | null = null;
	onerror: (() => void) | null = null;
	referrerPolicy = "";
	crossOrigin: string | null = null;
	static outcome: "load" | "error" = "load";
	set src(_: string) {
		queueMicrotask(() =>
			LoadingImage.outcome === "load" ? this.onload?.() : this.onerror?.(),
		);
	}
}

const realImage = window.Image;

afterEach(() => {
	window.Image = realImage;
	vi.useRealTimers();
});

describe("Avatar", () => {
	it("matches the React DOM contract with the fallback showing", async () => {
		const react = await renderReact(
			h(React.Avatar, null, h(React.AvatarFallback, null, "SB")),
		);
		const { container } = render(AvatarFixture);

		expect(snapshot(container)).toEqual(snapshot(react));
	});

	it("swaps the fallback for the image once it loads", async () => {
		LoadingImage.outcome = "load";
		Reflect.set(window, "Image", LoadingImage);
		render(AvatarFixture, { src: "/me.png" });
		expect(screen.getByText("SB")).toBeTruthy();

		await Promise.resolve();
		await tick();
		const image = screen.getByRole("img", { name: "Selemon" });
		expect(image.dataset.slot).toBe("avatar-image");
		expect(image.className).toBe("senly-avatar__image");
		expect(screen.queryByText("SB")).toBeNull();
	});

	it("keeps the fallback when the image fails", async () => {
		LoadingImage.outcome = "error";
		Reflect.set(window, "Image", LoadingImage);
		render(AvatarFixture, { src: "/broken.png" });

		await Promise.resolve();
		await tick();
		expect(screen.queryByRole("img")).toBeNull();
		expect(screen.getByText("SB")).toBeTruthy();
	});

	it("waits for the fallback delay", async () => {
		vi.useFakeTimers();
		render(AvatarFixture, { delay: 500 });
		await tick();
		expect(screen.queryByText("SB")).toBeNull();

		vi.advanceTimersByTime(500);
		await tick();
		expect(screen.getByText("SB")).toBeTruthy();
	});
});
