import { flushPromises, mount } from "@vue/test-utils";
import type { ReactElement } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach } from "vitest";
import type { VNode } from "vue";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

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
	return host.querySelector<HTMLElement>("[data-v-app]") ?? host;
}

const ID_REFERENCES: Record<string, true> = {
	id: true,
	for: true,
	"aria-labelledby": true,
	"aria-describedby": true,
	"aria-controls": true,
};

type Options = {
	/** Matching elements are compared by class only, without their tag or children. */
	opaque?: string[];
	/** Matching elements are left out entirely. */
	skip?: string[];
	/** Attributes left out on elements matching each selector. */
	ignore?: Record<string, string[]>;
};

/**
 * Serialises the light DOM (tags, every attribute but inline styles, merged text) with generated
 * ids renumbered in order of first appearance, so React and Vue output compare as plain strings.
 */
export function serialize(root: Element, options: Options = {}): string {
	const ids = new Map<string, string>();
	const idFor = (value: string) => {
		if (!ids.has(value)) ids.set(value, `id${ids.size}`);
		return ids.get(value)!;
	};
	const matches = (element: Element, selectors: string[] = []) =>
		selectors.some((selector) => element.matches(selector));

	const lines: string[] = [];
	const walk = (element: Element, depth: number) => {
		if (matches(element, options.skip)) return;
		const indent = "  ".repeat(depth);
		const opaque = matches(element, options.opaque);
		const ignored = Object.entries(options.ignore ?? {})
			.filter(([selector]) => element.matches(selector))
			.flatMap(([, names]) => names);
		const tag = opaque
			? "opaque"
			: element.tagName
					.toLowerCase()
					.replace(/^number-flow-.+$/, "number-flow");
		const attributes = Array.from(element.attributes)
			.filter(({ name }) => name !== "style" && !ignored.includes(name))
			.filter(({ name }) => !opaque || name === "class")
			.map(({ name, value }) => {
				const normalized = ID_REFERENCES[name]
					? value.split(" ").map(idFor).join(" ")
					: value;
				return `${name}="${normalized}"`;
			})
			.sort();
		lines.push(`${indent}<${[tag, ...attributes].join(" ")}>`);
		if (opaque) return;
		let text = "";
		const flush = () => {
			if (text !== "") lines.push(`${indent}  ${JSON.stringify(text)}`);
			text = "";
		};
		for (const child of element.childNodes) {
			if (child.nodeType === Node.TEXT_NODE) text += child.textContent ?? "";
			else if (child.nodeType === Node.ELEMENT_NODE) {
				flush();
				walk(child as Element, depth + 1);
			}
		}
		flush();
	};
	for (const child of root.children) walk(child, 0);
	return lines.join("\n");
}
