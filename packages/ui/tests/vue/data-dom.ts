import { flushPromises, mount } from "@vue/test-utils";
import type { ReactElement } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { vi } from "vitest";
import type { VNode } from "vue";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

export function waitForCalendarDay(day: string) {
	return vi.waitFor(() => {
		const button = document.querySelector<HTMLButtonElement>(
			`[data-day="${day}"] button`,
		);
		if (!button) throw new Error(`Missing calendar day ${day}`);
		return button;
	});
}

const CONTRACT = [
	"class",
	"role",
	"type",
	"disabled",
	"tabindex",
	"lang",
	"scope",
	"aria-label",
	"aria-hidden",
	"aria-selected",
	"aria-disabled",
	"aria-pressed",
	"aria-current",
	"aria-live",
	"aria-roledescription",
	"aria-multiselectable",
	"data-slot",
	"data-mode",
	"data-day",
	"data-month",
	"data-selected",
	"data-disabled",
	"data-hidden",
	"data-outside",
	"data-today",
	"data-active",
	"data-complete",
	"data-placeholder",
	"data-orientation",
	"data-density",
	"data-sticky-first",
	"data-sticky-last",
];

export interface Snapshot {
	tag: string;
	attributes: Record<string, string>;
}

export function snapshot(scope: ParentNode, selector = "*"): Snapshot[] {
	return Array.from(scope.querySelectorAll<HTMLElement>(selector), (node) => {
		const attributes: Record<string, string> = {};
		for (const name of CONTRACT) {
			const value = node.getAttribute(name);
			if (value !== null) attributes[name] = value;
		}
		return { tag: node.tagName, attributes };
	});
}

const cleanups: Array<() => void> = [];

export function cleanup(): void {
	for (const cleanup of cleanups.splice(0)) cleanup();
	document.body.innerHTML = "";
}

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
	return host.firstElementChild instanceof HTMLElement
		? host.firstElementChild
		: host;
}
