import { flushPromises } from "@vue/test-utils";
import type { ReactElement } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect } from "vitest";
import { createApp, type VNode } from "vue";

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
	const app = createApp({ render });
	app.mount(host);
	cleanups.push(() => app.unmount());
	await flushPromises();
	return host;
}

/** Renders both trees and asserts their outlines match. */
export async function expectSameDom(
	react: ReactElement,
	vue: () => VNode,
	options?: ParityOptions,
) {
	const reactHost = await renderReact(react);
	const vueHost = await renderVue(vue);
	expect(outline(vueHost, options)).toBe(outline(reactHost, options));
}

const ID_REFERENCES = [
	"id",
	"for",
	"aria-labelledby",
	"aria-describedby",
	"aria-controls",
];

// Library-private attributes: neither the shared CSS nor assistive technology reads them.
const PRIVATE = /^data-(reka|base-ui|state|v-)/;

export type ParityOptions = {
	/** Attributes to leave out, keyed by an element's first class (or tag). */
	ignore?: Record<string, string[]>;
};

/**
 * The DOM as an indented outline: tags, every attribute (generated ids
 * numbered by first appearance in the output, inline styles sorted) and text,
 * with adjacent text nodes merged so React's split text and Vue's single node
 * compare equal. The number-flow custom element's tag suffix and shadow
 * content are framework-specific, so only its own attributes are compared.
 */
export function outline(host: Element, options: ParityOptions = {}): string {
	const present = new Set(
		Array.from(host.querySelectorAll("[id]"), (node) => node.id),
	);
	const ids = new Map<string, string>();
	const number = (id: string) => {
		if (!present.has(id)) return `?${id}`;
		let numbered = ids.get(id);
		if (numbered === undefined) {
			numbered = `id${ids.size}`;
			ids.set(id, numbered);
		}
		return numbered;
	};

	const lines: string[] = [];
	const visit = (element: Element, depth: number) => {
		const pad = "  ".repeat(depth);
		const tag = element.tagName
			.toLowerCase()
			.replace(/^number-flow-.*/, "number-flow");
		const key = element.classList[0] ?? tag;
		// The Vue/Svelte AnimatedNumber sets tabular-nums inline because consumers may lack Tailwind's `tabular-nums` class.
		const skip = [
			...(options.ignore?.[key] ?? []),
			...(tag === "number-flow" ? ["style"] : []),
		];
		// React mirrors a controlled input's value into the attribute, Vue sets only the
		// property; the property is what the user sees, so compare that.
		const textInput =
			element instanceof HTMLInputElement &&
			!["checkbox", "radio"].includes(element.type);
		const attributes = Array.from(element.attributes)
			.filter(
				(attr) =>
					!PRIVATE.test(attr.name) &&
					!skip.includes(attr.name) &&
					!(textInput && attr.name === "value"),
			)
			.sort((a, b) => a.name.localeCompare(b.name))
			.map((attr) => {
				let value = attr.value;
				if (ID_REFERENCES.includes(attr.name)) {
					value = value.split(/\s+/).map(number).join(" ");
				}
				if (attr.name === "style") {
					value = value
						.split(";")
						.map((part) => part.trim().replace(/\s*:\s*/, ": "))
						.filter(Boolean)
						.sort()
						.join("; ");
				}
				return `${attr.name}="${value}"`;
			});
		if (textInput) attributes.push(`.value="${element.value}"`);
		attributes.sort();
		lines.push(
			`${pad}<${tag}${attributes.length ? ` ${attributes.join(" ")}` : ""}>`,
		);
		if (tag === "number-flow") return;
		let text = "";
		const flush = () => {
			const collapsed = text.replace(/\s+/g, " ");
			if (collapsed !== "") lines.push(`${pad}  "${collapsed}"`);
			text = "";
		};
		for (const child of element.childNodes) {
			if (child.nodeType === child.TEXT_NODE) text += child.textContent ?? "";
			else if (child instanceof Element) {
				flush();
				visit(child, depth + 1);
			}
		}
		flush();
	};
	for (const child of host.children) visit(child, 0);
	return lines.join("\n");
}
