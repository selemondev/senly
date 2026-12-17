import {
	Toaster as ReactToaster,
	toast as reactToast,
} from "@senly/ui/react/toast";
import { render, screen } from "@testing-library/svelte";
import userEvent from "@testing-library/user-event";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { tick } from "svelte";
import { afterEach, describe, expect, it, vi } from "vitest";

import { showToast } from "../../src/svelte/components/toast-store.svelte.js";
import { toast } from "../../src/svelte/toast.js";
import Fixture from "./fixtures/toast-fixture.svelte";
import { settle, snapshot } from "./overlay-parity.js";

async function clearToasts() {
	toast.dismiss();
	await tick();
	await settle();
}

afterEach(clearToasts);

const toasts = () =>
	Array.from(document.querySelectorAll<HTMLElement>('[data-slot="toast"]'));

describe("Toast", () => {
	it("matches the React DOM contract for a plain and an actionable toast", async () => {
		const host = document.createElement("div");
		document.body.append(host);
		const root = createRoot(host);
		await act(async () => root.render(createElement(ReactToaster)));
		await act(async () => {
			reactToast.success({
				title: "Saved",
				description: "Done",
				action: { label: "Undo", onClick: () => {} },
			});
			reactToast({ title: "Plain" });
			await settle();
		});
		const react = snapshot();
		await act(async () => root.unmount());
		document.body.innerHTML = "";

		render(Fixture);
		toast.success({
			title: "Saved",
			description: "Done",
			action: { label: "Undo", onClick: () => {} },
		});
		toast({ title: "Plain" });
		await tick();
		await settle();
		expect(snapshot()).toEqual(react);
	});

	it("shows a typed toast in the Notifications region and closes it", async () => {
		render(Fixture);
		expect(screen.getByText("App").tagName).toBe("P");
		toast.success({ title: "Saved", description: "Payment received" });
		await tick();

		const region = screen.getByRole("region", { name: "Notifications" });
		const item = screen.getByRole("dialog");
		expect(region.contains(item)).toBe(true);
		expect(item.dataset.type).toBe("success");
		expect(item.getAttribute("aria-labelledby")).toBe(
			screen.getByText("Saved").id,
		);
		expect(item.getAttribute("aria-describedby")).toBe(
			screen.getByText("Payment received").id,
		);
		expect(item.querySelector('[data-slot="toast-icon"]')).not.toBeNull();

		const close = item.querySelector<HTMLElement>(".senly-toast__close");
		expect(close?.getAttribute("aria-label")).toBe("Close notification");
		if (close) await userEvent.click(close);
		await settle();
		expect(toasts()).toHaveLength(0);
	});

	it("announces errors as high-priority alerts", async () => {
		render(Fixture);
		toast.error({ title: "Card declined", description: "Try another card" });
		await tick();

		const item = toasts()[0];
		expect(item?.getAttribute("role")).toBe("alertdialog");
		expect(item?.getAttribute("aria-hidden")).toBe("true");
		expect(screen.getByRole("alert").textContent).toContain("Card declined");
	});

	it("runs the action and closes the toast", async () => {
		const onClick = vi.fn();
		render(Fixture);
		toast({ title: "Archived", action: { label: "Undo", onClick } });
		await tick();

		await userEvent.click(screen.getByRole("button", { name: "Undo" }));
		await settle();
		expect(onClick).toHaveBeenCalledTimes(1);
		expect(toasts()).toHaveLength(0);
	});

	it("marks toasts beyond the limit as limited and inert", async () => {
		render(Fixture, { limit: 1 });
		toast({ title: "First" });
		toast({ title: "Second" });
		await tick();

		const [newest, oldest] = toasts();
		expect(newest?.textContent).toContain("Second");
		expect(newest?.hasAttribute("data-limited")).toBe(false);
		expect(oldest?.hasAttribute("data-limited")).toBe(true);
		expect(oldest?.hasAttribute("inert")).toBe(true);
		expect(
			oldest
				?.querySelector(".senly-toast__content")
				?.hasAttribute("data-behind"),
		).toBe(true);
	});

	it("replaces the toast in the same slot instead of stacking", async () => {
		render(Fixture);
		showToast("success", { title: "Copied" }, "copy");
		showToast("error", { title: "Copy failed" }, "copy");
		await tick();

		expect(toasts()).toHaveLength(1);
		expect(toasts()[0]?.dataset.type).toBe("error");
		expect(toasts()[0]?.textContent).toContain("Copy failed");
	});

	it("moves a promise toast from loading to its outcome", async () => {
		render(Fixture);
		const { promise, resolve } = Promise.withResolvers<number>();
		const settled = toast.promise(promise, {
			loading: { title: "Saving" },
			success: (value) => ({ title: `Saved ${value}` }),
			error: { title: "Failed" },
		});
		await tick();
		expect(toasts()[0]?.dataset.type).toBe("loading");

		resolve(3);
		expect(await settled).toEqual({ ok: true, value: 3 });
		await tick();
		expect(toasts()).toHaveLength(1);
		expect(toasts()[0]?.dataset.type).toBe("success");
		expect(toasts()[0]?.textContent).toContain("Saved 3");
	});

	it("closes the focused toast on Escape", async () => {
		render(Fixture);
		toast({ title: "Heads up" });
		await tick();

		toasts()[0]?.focus();
		await userEvent.keyboard("{Escape}");
		await settle();
		expect(toasts()).toHaveLength(0);
	});

	it("dismisses itself after its timeout and pauses while hovered", async () => {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
		try {
			render(Fixture);
			toast.info({ title: "Synced" });
			await tick();
			const region = screen.getByRole("region", { name: "Notifications" });

			region.dispatchEvent(new MouseEvent("mouseenter"));
			vi.advanceTimersByTime(6000);
			await tick();
			expect(toasts()[0]?.hasAttribute("data-ending-style")).toBe(false);
			expect(toasts()[0]?.hasAttribute("data-expanded")).toBe(true);

			region.dispatchEvent(new MouseEvent("mouseleave"));
			vi.advanceTimersByTime(5000);
			await tick();
			expect(toasts()[0]?.hasAttribute("data-ending-style")).toBe(true);
		} finally {
			vi.useRealTimers();
		}
	});
});
