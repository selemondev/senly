import type { ReactElement } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const CONTRACT = [
	"class",
	"role",
	"type",
	"disabled",
	"tabindex",
	"for",
	"placeholder",
	"inputmode",
	"maxlength",
	"autocomplete",
	"aria-checked",
	"aria-pressed",
	"aria-expanded",
	"aria-haspopup",
	"aria-autocomplete",
	"aria-selected",
	"aria-disabled",
	"aria-required",
	"aria-invalid",
	"aria-label",
	"aria-hidden",
	"aria-live",
	"aria-atomic",
	"aria-roledescription",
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
	"data-side",
];

export interface Snapshot {
	key: string;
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
		return { key: `${node.tagName.toLowerCase()} ${key}`, attributes };
	});
}

const cleanups: Array<() => void> = [];

export function unmountReact(): void {
	for (const cleanup of cleanups.splice(0)) cleanup();
}

export async function renderReact(element: ReactElement): Promise<HTMLElement> {
	const host = document.createElement("div");
	document.body.append(host);
	const root = createRoot(host);
	await act(async () => root.render(element));
	cleanups.push(() => {
		act(() => root.unmount());
		host.remove();
	});
	return host;
}

export async function reactAct(run: () => void | Promise<void>): Promise<void> {
	await act(async () => {
		await run();
	});
}
