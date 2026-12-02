import { flushPromises, mount } from "@vue/test-utils";
import type { ReactElement } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach } from "vitest";
import type { VNode } from "vue";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const CONTRACT = [
	"class",
	"role",
	"type",
	"disabled",
	"tabindex",
	"aria-checked",
	"aria-pressed",
	"aria-expanded",
	"aria-haspopup",
	"aria-selected",
	"aria-disabled",
	"aria-invalid",
	"aria-required",
	"aria-label",
	"aria-hidden",
	"data-slot",
	"data-variant",
	"data-size",
	"data-align",
	"data-required",
	"data-disabled",
	"data-invalid",
	"data-checked",
	"data-unchecked",
	"data-indeterminate",
	"data-pressed",
	"data-popup-open",
	"data-selected",
	"data-highlighted",
	"data-orientation",
	"data-open",
];

export interface Snapshot {
	key: string;
	tag: string;
	attributes: Record<string, string>;
}

export type Exceptions = Record<string, string[]>;

export function snapshot(
	scope: ParentNode,
	except: Exceptions = {},
): Snapshot[] {
	const nodes = scope.querySelectorAll<HTMLElement>(
		"[data-slot], [class*='senly-']",
	);
	return Array.from(nodes, (node) => {
		const key = node.dataset.slot ?? node.classList[0] ?? node.tagName;
		const skipped = [...(except[key] ?? []), ...(except["*"] ?? [])];
		const attributes: Record<string, string> = {};
		for (const name of CONTRACT) {
			const value = node.getAttribute(name);
			if (value !== null && !skipped.includes(name)) attributes[name] = value;
		}
		return { key, tag: node.tagName, attributes };
	});
}

const cleanups: Array<() => void> = [];

afterEach(() => {
	for (const cleanup of cleanups.splice(0)) cleanup();
	document.body.innerHTML = "";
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
