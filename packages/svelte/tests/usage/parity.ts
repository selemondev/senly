import { render } from "@testing-library/svelte";
import type { ReactElement } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { tick } from "svelte";
import type { Component } from "svelte";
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

const ID_REFERENCES = {
	id: true,
	for: true,
	"aria-labelledby": true,
	"aria-describedby": true,
	"aria-controls": true,
	"aria-activedescendant": true,
	list: true,
} satisfies Record<string, true>;

// Library-private markers (bits-ui, Base UI) and generated ids are not part of the shared contract.
const PRIVATE_ATTRIBUTE =
	/^data-(state|bits-|base-ui|.*-(root|trigger|item|content|thumb)$)/;

export interface TreeOptions {
	ignoreAttributes?: string[];
	/** Attributes to ignore only on elements matching the selector key. */
	ignoreAttributesOn?: Record<string, string[]>;
	ignoreSelectors?: string[];
}

export interface TreeNode {
	tag: string;
	attributes: Record<string, string>;
	children: Array<TreeNode | string>;
}

export function domTree(root: Element, options: TreeOptions = {}): TreeNode[] {
	const ids = new Map<string, string>();
	const alias = (value: string) =>
		value
			.split(/\s+/)
			.filter(Boolean)
			.map((id) => {
				if (!ids.has(id)) ids.set(id, `id${ids.size}`);
				return ids.get(id);
			})
			.join(" ");
	const ignored = new Set(options.ignoreAttributes ?? []);
	const skip = (element: Element) =>
		(options.ignoreSelectors ?? []).some((selector) =>
			element.matches(selector),
		);

	const visit = (element: Element): TreeNode => {
		const attributes: Record<string, string> = {};
		const ignoredHere = Object.entries(options.ignoreAttributesOn ?? {})
			.filter(([selector]) => element.matches(selector))
			.flatMap(([, names]) => names);
		for (const { name, value } of Array.from(element.attributes)) {
			if (
				ignored.has(name) ||
				ignoredHere.includes(name) ||
				PRIVATE_ATTRIBUTE.test(name)
			)
				continue;
			if (name === "style") continue;
			if (name === "class") {
				const classes = value.split(/\s+/).filter(Boolean).sort().join(" ");
				if (classes) attributes.class = classes;
				continue;
			}
			attributes[name] = Object.hasOwn(ID_REFERENCES, name)
				? alias(value)
				: value;
		}
		const children: Array<TreeNode | string> = [];
		let text = "";
		const flush = () => {
			const normalised = text.replace(/\s+/g, " ").trim();
			if (normalised) children.push(normalised);
			text = "";
		};
		for (const child of Array.from(element.childNodes)) {
			if (child.nodeType === Node.TEXT_NODE) {
				text += child.textContent ?? "";
			} else if (child instanceof Element) {
				if (skip(child)) continue;
				flush();
				children.push(visit(child));
			}
		}
		flush();
		return { tag: element.tagName.toLowerCase(), attributes, children };
	};

	return Array.from(root.children)
		.filter((child) => !skip(child))
		.map(visit);
}

export function styleOf(root: Element, selector: string): string[] {
	return Array.from(
		root.querySelectorAll<HTMLElement>(selector),
		(element) => element.style.cssText,
	);
}
