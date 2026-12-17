import * as React from "@senly/ui/react/toast";
import { act, createElement as r } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { h } from "vue";

import { Toaster, toast } from "../../src/vue/toast";
import {
	cleanup,
	find,
	renderReact,
	renderVue,
	settle,
	snapshot,
} from "./overlay-helpers";

afterEach(() => {
	toast.dismiss();
	cleanup();
});

const except = {
	"*": ["role", "aria-hidden"],
	toaster: ["class", "aria-label"],
};

function titles(): string[] {
	return Array.from(
		document.querySelectorAll(
			"[data-slot=toast]:not([data-ending-style]) .senly-toast__title",
		),
		(node) => node.textContent ?? "",
	);
}

function alerts(): Element[] {
	return Array.from(document.querySelectorAll("[role=alert]")).filter(
		(node) => node.closest("[hidden]") === null,
	);
}

describe("Toast parity", () => {
	it("matches the React DOM for a success toast with an action", async () => {
		await renderReact(r(React.Toaster));
		await act(async () => {
			React.toast.success({
				title: "Saved",
				description: "Plan updated",
				action: { label: "Undo", onClick() {} },
			});
		});
		await act(settle);
		const react = snapshot(document.body, except);
		await act(async () => React.toast.dismiss());
		cleanup();
		await renderVue(() => h(Toaster));
		toast.success({
			title: "Saved",
			description: "Plan updated",
			action: { label: "Undo", onClick() {} },
		});
		await settle();
		expect(snapshot(document.body, except)).toEqual(react);
	});
});

describe("Toast behavior", () => {
	it("runs the action and closes the toast", async () => {
		const onClick = vi.fn();
		await renderVue(() => h(Toaster));
		toast.info({ title: "Archived", action: { label: "Undo", onClick } });
		await settle();
		find(".senly-toast__action")?.click();
		await settle();
		expect(onClick).toHaveBeenCalledTimes(1);
		expect(titles()).toEqual([]);
	});

	it("turns a loading toast into the promise outcome", async () => {
		await renderVue(() => h(Toaster));
		const work = Promise.withResolvers<string>();
		const result = toast.promise(work.promise, {
			loading: { title: "Saving plan" },
			success: (name) => ({ title: `Saved ${name}` }),
			error: { title: "Couldn't save plan" },
		});
		await settle();
		expect(find("[data-slot=toast]")?.getAttribute("data-type")).toBe(
			"loading",
		);
		work.resolve("Pro");
		expect(await result).toEqual({ ok: true, value: "Pro" });
		await settle();
		expect(titles()).toEqual(["Saved Pro"]);
		expect(find("[data-slot=toast]")?.getAttribute("data-type")).toBe(
			"success",
		);
	});

	it("marks toasts beyond the limit and closes one from its close button", async () => {
		await renderVue(() => h(Toaster, { limit: 2 }));
		toast({ title: "One" });
		toast({ title: "Two" });
		toast({ title: "Three" });
		await settle();
		expect(
			document.querySelectorAll("[data-slot=toast][data-limited]"),
		).toHaveLength(1);
		find(".senly-toast__close")?.click();
		await settle();
		expect(titles()).not.toContain("Three");
	});

	it("renders a component or render function as the title and description", async () => {
		await renderVue(() => h(Toaster));
		toast.success({
			title: () => h("strong", "Plan saved"),
			description: { render: () => h("em", "Pro, billed yearly") },
		});
		await settle();
		expect(find(".senly-toast__title strong")?.textContent).toBe("Plan saved");
		expect(find(".senly-toast__description em")?.textContent).toBe(
			"Pro, billed yearly",
		);
	});

	it("exposes one polite live region on the viewport, like React", async () => {
		await renderVue(() => h(Toaster));
		toast({ title: "Copied" });
		await settle();
		const viewport = find("[data-slot=toaster]");
		expect(viewport?.className).toBe("senly-toast__viewport");
		expect(viewport?.getAttribute("role")).toBe("region");
		expect(viewport?.getAttribute("aria-live")).toBe("polite");
		expect(viewport?.getAttribute("aria-atomic")).toBe("false");
		expect(viewport?.getAttribute("aria-relevant")).toBe("additions text");
		expect(viewport?.getAttribute("aria-label")).toBe("Notifications");
		expect(document.querySelectorAll("[role=region]")).toHaveLength(1);
		expect(viewport?.querySelector("[data-slot=toast]")?.textContent).toContain(
			"Copied",
		);
		expect(alerts()).toHaveLength(0);
	});

	it("announces a high-priority error through an alert, as React does", async () => {
		await renderVue(() => h(Toaster));
		toast.error({ title: "Payment failed", description: "Card declined" });
		await settle();
		const root = find("[data-slot=toast]");
		expect(root?.getAttribute("role")).toBe("alertdialog");
		expect(root?.getAttribute("aria-hidden")).toBe("true");
		expect(alerts().map((node) => node.textContent)).toEqual([
			"Payment failedCard declined",
		]);
	});
});
