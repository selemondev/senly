import { flushPromises, mount } from "@vue/test-utils";
import type { ReactElement } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { VNode } from "vue";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const CONTRACT = [
	"class",
	"role",
	"type",
	"aria-haspopup",
	"aria-expanded",
	"aria-checked",
	"aria-orientation",
	"aria-label",
	"aria-hidden",
	"data-slot",
	"data-variant",
	"data-side",
	"data-open",
	"data-closed",
	"data-popup-open",
	"data-checked",
	"data-unchecked",
	"data-disabled",
	"data-type",
];

export interface Snapshot {
	key: string;
	attributes: Record<string, string>;
}
export type Exceptions = Record<string, string[]>;

export function snapshot(
	scope: ParentNode = document.body,
	except: Exceptions = {},
): Snapshot[] {
	const nodes = scope.querySelectorAll<Element>(
		"[data-slot], [class*='senly-']",
	);
	return Array.from(nodes, (node) => {
		const key =
			node.getAttribute("data-slot") ?? node.classList[0] ?? node.tagName;
		const skipped = [...(except[key] ?? []), ...(except["*"] ?? [])];
		const attributes: Snapshot["attributes"] = { tag: node.tagName };
		for (const name of CONTRACT) {
			const value = node.getAttribute(name);
			if (value !== null && !skipped.includes(name)) attributes[name] = value;
		}
		return { key, attributes };
	});
}

const cleanups: Array<() => void> = [];

export function cleanup(): void {
	for (const run of cleanups.splice(0)) run();
	document.body.innerHTML = "";
}

export async function frame(): Promise<void> {
	const next = Promise.withResolvers<number>();
	requestAnimationFrame(next.resolve);
	await next.promise;
}

export async function renderReact(element: ReactElement): Promise<HTMLElement> {
	const host = document.createElement("div");
	document.body.append(host);
	const root = createRoot(host);
	await act(async () => root.render(element));
	await act(frame);
	cleanups.push(() => act(() => root.unmount()));
	return host;
}

export async function renderVue(render: () => VNode): Promise<HTMLElement> {
	const host = document.createElement("div");
	document.body.append(host);
	const wrapper = mount({ render }, { attachTo: host });
	cleanups.push(() => wrapper.unmount());
	await settle();
	return host;
}

export async function settle(): Promise<void> {
	await flushPromises();
	await frame();
	await flushPromises();
}

export function pointer(type: string, target: Element | null): void {
	target?.dispatchEvent(
		new PointerEvent(type, { bubbles: true, button: 0, pointerType: "mouse" }),
	);
}

export function key(target: Element | null, value: string): void {
	target?.dispatchEvent(
		new KeyboardEvent("keydown", { bubbles: true, key: value }),
	);
}

export function find(selector: string): HTMLElement | null {
	return document.body.querySelector<HTMLElement>(selector);
}

export function mergePositioner(
	entries: Snapshot[],
	positioner: string,
	content: string,
): Snapshot[] {
	return entries.flatMap((entry) => {
		if (entry.key === positioner) return [];
		if (entry.key !== content) return [entry];
		const attributes = {
			...entry.attributes,
			class: `${entry.attributes.class} ${positioner}`,
		};
		return [{ ...entry, attributes }];
	});
}
