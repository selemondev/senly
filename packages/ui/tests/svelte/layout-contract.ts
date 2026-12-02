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
	"inert",
	"href",
	"aria-checked",
	"aria-pressed",
	"aria-expanded",
	"aria-selected",
	"aria-disabled",
	"aria-label",
	"aria-hidden",
	"aria-busy",
	"aria-current",
	"aria-orientation",
	"aria-valuenow",
	"aria-valuemin",
	"aria-valuemax",
	"aria-valuetext",
	"data-slot",
	"data-variant",
	"data-size",
	"data-state",
	"data-disabled",
	"data-pressed",
	"data-orientation",
	"data-open",
	"data-closed",
	"data-active",
	"data-panel-open",
	"data-side",
	"data-collapsible",
	"data-density",
	"data-pinned",
	"data-pending",
	"data-copied",
	"data-icon",
	"data-indeterminate",
	"data-progressing",
	"data-complete",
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
		const key =
			node.dataset.slot ?? node.classList[0] ?? node.tagName.toLowerCase();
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

export function cleanupReact(): void {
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
