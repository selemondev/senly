import { flushPromises, mount } from "@vue/test-utils";
import type { ReactElement } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { VNode } from "vue";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

export type DomTree = {
	tag: string;
	attributes: Record<string, string>;
	children: Array<DomTree | string>;
};

/** Attributes no stylesheet or assistive technology reads: library-private state and inline geometry. */
const PRIVATE_ATTRIBUTE = /^(data-reka-|data-base-ui-|data-state$|style$|dir$)/;

/**
 * Select trigger attributes owned by the primitive, not the billing markup (see tests/parity.test.ts):
 * Base UI adds a redundant tabindex to the native button; reka-ui adds combobox aria-autocomplete/aria-required.
 */
const SELECT_TRIGGER_ATTRIBUTES = [
	"tabindex",
	"aria-autocomplete",
	"aria-required",
];

/** Hidden form proxies the select libraries add for native form submission (Base UI an <input>, reka-ui a <select>). */
function isFormProxy(element: Element) {
	return (
		(element.tagName === "INPUT" || element.tagName === "SELECT") &&
		element.getAttribute("aria-hidden") === "true" &&
		element.getAttribute("tabindex") === "-1"
	);
}

const cleanups: Array<() => void> = [];

export function cleanup() {
	for (const run of cleanups.splice(0)) run();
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
	return host;
}

/**
 * The rendered section's element tree with generated ids replaced by `ID`. Inputs report their live
 * `value`/`checked` state instead of attributes, since React mirrors them into attributes and Vue sets properties.
 */
export function domTree(host: Element): DomTree {
	const root = host.querySelector("section")!;
	const base = (root.getAttribute("aria-labelledby") ?? "").replace(
		/-title$/,
		"",
	);
	return walk(root, (value) => (base ? value.split(base).join("ID") : value));
}

function walk(element: Element, normalise: (value: string) => string): DomTree {
	const tag = element.tagName.toLowerCase().startsWith("number-flow-")
		? "number-flow"
		: element.tagName.toLowerCase();
	const attributes: Record<string, string> = {};
	for (const { name, value } of Array.from(element.attributes)) {
		if (PRIVATE_ATTRIBUTE.test(name)) continue;
		if (
			element.getAttribute("data-slot") === "select-trigger" &&
			SELECT_TRIGGER_ATTRIBUTES.includes(name)
		)
			continue;
		if (
			element instanceof HTMLInputElement &&
			(name === "value" || name === "checked")
		)
			continue;
		attributes[name] = normalise(value);
	}
	if (element instanceof HTMLInputElement) {
		attributes[":value"] = element.value;
		if (element.type === "radio" || element.type === "checkbox")
			attributes[":checked"] = String(element.checked);
	}
	const children: Array<DomTree | string> = [];
	let text = "";
	if (tag !== "number-flow") {
		for (const node of Array.from(element.childNodes)) {
			if (node instanceof Element) {
				if (text) children.push(text);
				text = "";
				if (!isFormProxy(node)) children.push(walk(node, normalise));
			} else if (node instanceof Text) {
				text += node.data;
			}
		}
	}
	if (text) children.push(text);
	return {
		tag,
		attributes: Object.fromEntries(Object.entries(attributes).sort()),
		children,
	};
}
