import { render } from "@testing-library/svelte";
import type { ReactElement } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Component } from "svelte";
import { tick } from "svelte";
import { afterEach } from "vitest";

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

export async function renderSvelte<Props extends Record<string, unknown>>(
	component: Component<Props>,
	props: Props,
): Promise<HTMLElement> {
	const host = document.createElement("div");
	document.body.append(host);
	render(component, { props, target: host });
	await tick();
	return host;
}

const ID_ATTRIBUTE =
	/^(id|for|name|aria-labelledby|aria-describedby|aria-controls)$/;

// Select internals differ between Base UI and bits-ui; the shared contract is the trigger's classes, role,
// label wiring and rendered value.
const SELECT_TRIGGER_ATTRIBUTE = /^(class|role|id|aria-labelledby|type)$/;
const LIBRARY_ATTRIBUTE =
	/^data-(state|bits-|base-ui|select-)|^data-.*-(root|trigger|item|content|value|viewport)$/;

/**
 * Serialises a rendered tree with generated ids replaced by `ID`, input state read from properties,
 * whitespace kept exactly, and the animated-number custom element reduced to its tag.
 */
export function serialise(root: Element): string {
	const labelled = root.querySelector("[aria-labelledby$='-title']");
	const base =
		labelled?.getAttribute("aria-labelledby")?.replace(/-title$/, "") ?? "";
	const out: string[] = [];
	const walk = (node: Node, depth: number) => {
		const pad = "  ".repeat(depth);
		if (node.nodeType === Node.TEXT_NODE) {
			if (node.textContent)
				out.push(`${pad}${JSON.stringify(node.textContent)}`);
			return;
		}
		if (!(node instanceof Element)) return;
		const tag = node.tagName.toLowerCase();
		if (tag.startsWith("number-flow-")) {
			out.push(`${pad}<number-flow class="${node.getAttribute("class")}">`);
			return;
		}
		if (tag === "input" && node.id.endsWith("-hidden-input")) return;
		const trigger = node.getAttribute("data-slot") === "select-trigger";
		const selectValue = node.getAttribute("data-slot") === "select-value";
		const attributes: string[] = [];
		for (const { name, value } of node.attributes) {
			if (
				trigger
					? !SELECT_TRIGGER_ATTRIBUTE.test(name)
					: LIBRARY_ATTRIBUTE.test(name)
			)
				continue;
			if (selectValue && name === "id") continue;
			if (tag === "input" && (name === "value" || name === "checked")) continue;
			let shown = value;
			if (ID_ATTRIBUTE.test(name) && base) shown = value.split(base).join("ID");
			if (name === "style" && node instanceof HTMLElement)
				shown = node.style.cssText;
			attributes.push(`${name}=${JSON.stringify(shown)}`);
		}
		attributes.sort();
		if (node instanceof HTMLInputElement) {
			attributes.push(`.value=${JSON.stringify(node.value)}`);
			if (node.type === "radio" || node.type === "checkbox")
				attributes.push(`.checked=${node.checked}`);
		}
		out.push(
			`${pad}<${tag}${attributes.length ? ` ${attributes.join(" ")}` : ""}>`,
		);
		const children: Node[] = [];
		for (const child of node.childNodes) {
			if (
				child.nodeType !== Node.TEXT_NODE &&
				child.nodeType !== Node.ELEMENT_NODE
			)
				continue;
			if (child.nodeType === Node.TEXT_NODE && !child.textContent) continue;
			const last = children.at(-1);
			// bits-ui's Select root template puts a space between its portal and its hidden input.
			if (
				child.nodeType === Node.TEXT_NODE &&
				child.textContent === " " &&
				last instanceof Element &&
				last.getAttribute("data-slot") === "select-trigger"
			)
				continue;
			if (
				child.nodeType === Node.TEXT_NODE &&
				last?.nodeType === Node.TEXT_NODE
			)
				children[children.length - 1] = document.createTextNode(
					(last.textContent ?? "") + (child.textContent ?? ""),
				);
			else children.push(child);
		}
		for (const child of children) walk(child, depth + 1);
	};
	for (const child of root.children) walk(child, 0);
	return out.join("\n");
}
