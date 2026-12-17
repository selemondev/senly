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
	"aria-checked",
	"aria-expanded",
	"aria-haspopup",
	"aria-disabled",
	"aria-label",
	"aria-hidden",
	"aria-orientation",
	"data-slot",
	"data-variant",
	"data-size",
	"data-side",
	"data-align",
	"data-disabled",
	"data-checked",
	"data-unchecked",
	"data-highlighted",
	"data-orientation",
	"data-popup-open",
	"data-pressed",
	"data-open",
	"data-closed",
	"data-type",
	"data-behind",
	"data-expanded",
	"data-senly-toast-avoid",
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
		return { key, attributes };
	});
}

export async function reactSnapshot(
	element: ReactElement,
	except: Exceptions = {},
): Promise<Snapshot[]> {
	const host = document.createElement("div");
	document.body.append(host);
	const root = createRoot(host);
	await act(async () => root.render(element));
	await act(async () => {
		await settle();
	});
	const result = snapshot(document.body, except);
	await act(async () => root.unmount());
	document.body.innerHTML = "";
	return result;
}

export async function settle(): Promise<void> {
	const { promise, resolve } = Promise.withResolvers<void>();
	setTimeout(resolve, 20);
	await promise;
}
