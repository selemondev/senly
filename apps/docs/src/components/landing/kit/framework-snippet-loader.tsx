"use client";

import {
	createElement,
	type ComponentType,
	type CSSProperties,
	type ReactNode,
} from "react";

import type { HighlightedFile } from "./code-window-view";

type ScalarProp = string | number | boolean;
type CompactProps = Record<string, ScalarProp> | null;
type CompactNode = string | [string, CompactProps, CompactNode[]];
type SnippetComponents = Record<string, ComponentType<{ children: ReactNode }>>;

interface SnippetBundle {
	files: { name: string; tree: CompactNode }[];
}

interface ElementProps {
	key: number;
	className?: string;
	style?: CSSProperties;
	[attr: string]: ScalarProp | CSSProperties | undefined;
}

function parseStyle(css: string): CSSProperties {
	const entries: [string, string][] = [];
	for (const decl of css.split(";")) {
		const idx = decl.indexOf(":");
		if (idx <= 0) continue;
		const prop = decl.slice(0, idx).trim();
		const val = decl.slice(idx + 1).trim();
		if (!prop || !val) continue;
		const key = prop.startsWith("--")
			? prop
			: prop.replaceAll(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());
		entries.push([key, val]);
	}
	// SAFETY: Object.fromEntries over camelCase CSS property names and CSS custom properties produces a valid React CSSProperties map.
	return Object.fromEntries(entries) as CSSProperties;
}

function toReactProps(raw: CompactProps, key: number): ElementProps {
	const props: ElementProps = { key };
	if (!raw) return props;
	for (const [k, v] of Object.entries(raw)) {
		if (
			k === "style" &&
			Object.prototype.toString.call(v) === "[object String]"
		) {
			props.style = parseStyle(String(v));
		} else {
			props[k] = v;
		}
	}
	return props;
}

function renderCompactNode(
	node: CompactNode,
	key: number,
	components?: SnippetComponents,
): ReactNode {
	if (!Array.isArray(node)) return node;
	const [tag, rawProps, children] = node;
	const renderedChildren = children.map((child, idx) =>
		renderCompactNode(child, idx, components),
	);
	const props = toReactProps(rawProps, key);
	const Component = components?.[tag];
	if (Component)
		return createElement(Component, { ...props, children: renderedChildren });
	return createElement(tag, props, ...renderedChildren);
}

async function plainFiles(id: string): Promise<HighlightedFile[]> {
	const { FRAMEWORK_FILES } = await import("../frameworks-snippets");
	const sources = Object.entries(FRAMEWORK_FILES).find(
		([key]) => key === id,
	)?.[1];
	if (!sources) throw new Error("Unknown framework");
	return sources.map(({ name, code }) => ({
		name,
		node: (
			<pre>
				<code>
					{code.split("\n").map((line, index) => (
						<span key={index} className="line">
							{line}
						</span>
					))}
				</code>
			</pre>
		),
	}));
}

const bundleCache = new Map<string, Promise<HighlightedFile[]>>();

export function loadFrameworkFiles(
	theme: "dark" | "light",
	id: string,
	components?: SnippetComponents,
): Promise<HighlightedFile[]> {
	const cacheKey = `${theme}:${id}`;
	const existing = bundleCache.get(cacheKey);
	if (existing) return existing;

	const promise = fetch(`/snippets/frameworks/${theme}/${id}.json`)
		.then(async (res) => {
			if (!res.ok) throw new Error(`Failed to load ${id} snippets`);
			// SAFETY: Static JSON written by scripts/generate-framework-snippets.ts with SnippetBundle shape.
			const data = (await res.json()) as SnippetBundle;
			if (!data.files.length) throw new Error("Empty snippet bundle");
			return data.files.map((file) => ({
				name: file.name,
				node: renderCompactNode(file.tree, 0, components),
			}));
		})
		.catch(() => {
			bundleCache.delete(cacheKey);
			return plainFiles(id).catch(() => [
				{
					name: "Source unavailable",
					node: (
						<p role="status" className="p-4 text-sm">
							Couldn’t load this example. Check your connection and reload.
						</p>
					),
				},
			]);
		});

	bundleCache.set(cacheKey, promise);
	return promise;
}

export function prefetchFrameworkFiles(
	theme: "dark" | "light",
	id: string,
	components?: SnippetComponents,
): void {
	if (id === "nextjs") return;
	void loadFrameworkFiles(theme, id, components);
}
