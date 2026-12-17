import { flushPromises, mount } from "@vue/test-utils";
import type { ReactElement } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, vi } from "vitest";
import type { VNode } from "vue";
import { nextTick } from "vue";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const CONTRACT = [
	"class",
	"role",
	"type",
	"disabled",
	"tabindex",
	"inert",
	"aria-expanded",
	"aria-selected",
	"aria-disabled",
	"aria-label",
	"aria-hidden",
	"aria-current",
	"aria-busy",
	"aria-orientation",
	"aria-valuemin",
	"aria-valuemax",
	"aria-valuenow",
	"aria-valuetext",
	"data-slot",
	"data-variant",
	"data-size",
	"data-side",
	"data-collapsible",
	"data-density",
	"data-pinned",
	"data-disabled",
	"data-pending",
	"data-active",
	"data-open",
	"data-closed",
	"data-panel-open",
	"data-orientation",
	"data-progressing",
	"data-complete",
	"data-indeterminate",
	"data-copied",
];

interface Snapshot {
	key: string;
	attributes: Record<string, string>;
}

function snapshot(scope: ParentNode): Snapshot[] {
	const nodes = scope.querySelectorAll<HTMLElement>(
		"[data-slot], [class*='senly-']",
	);
	return Array.from(nodes, (node) => {
		const attributes: Record<string, string> = {};
		for (const name of CONTRACT) {
			const value = node.getAttribute(name);
			if (value !== null) attributes[name] = value;
		}
		return {
			key: node.dataset.slot ?? node.classList[0] ?? node.tagName,
			attributes,
		};
	});
}

const cleanups: Array<() => void> = [];

afterEach(() => {
	for (const cleanup of cleanups.splice(0)) cleanup();
	document.body.innerHTML = "";
	vi.useRealTimers();
});

export async function renderReact(element: ReactElement): Promise<HTMLElement> {
	const host = document.createElement("div");
	document.body.append(host);
	const root = createRoot(host);
	await act(async () => root.render(element));
	cleanups.push(() => act(() => root.unmount()));
	return host;
}

export async function renderVue(render: () => VNode): Promise<HTMLElement> {
	const host = document.createElement("div");
	document.body.append(host);
	const wrapper = mount({ render }, { attachTo: host });
	cleanups.push(() => wrapper.unmount());
	await flushPromises();
	return host;
}

export async function expectParity(
	react: ReactElement,
	vue: () => VNode,
): Promise<void> {
	const expected = snapshot(await renderReact(react));
	expect(expected.length).toBeGreaterThan(0);
	expect(snapshot(await renderVue(vue))).toEqual(expected);
}

export async function frames(): Promise<void> {
	await vi.advanceTimersByTimeAsync(50);
	await nextTick();
}

export async function expectSameMarkup(
	react: ReactElement,
	vue: () => VNode,
): Promise<void> {
	const expected = (await renderReact(react)).innerHTML;
	const host = await renderVue(vue);
	expect(host.querySelector("[data-v-app]")?.innerHTML).toBe(expected);
}
