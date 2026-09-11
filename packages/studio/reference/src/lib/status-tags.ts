import { type RefObject, useEffect, useRef } from "react";

/**
 * Fumadocs prints every response status in the same foreground, so a 500 reads
 * exactly like a 200. We do not own that render tree and it exposes no per-status
 * hook, so the code is recovered from the DOM and written back as
 * `data-status-class`; `styles.css` owns the colour.
 */

// A response tab names its panel `…-content-200`. The Response Body accordion
// trigger carries no such attribute, so its code has to come from its own text.
const TAB_PANEL_CODE = /-content-([1-5]\d{2})$/;
const BARE_CODE = /^[1-5]\d{2}$/;

const statusClassOf = (element: Element): string | null => {
	const controls = element.getAttribute("aria-controls");
	const panel = controls === null ? null : TAB_PANEL_CODE.exec(controls);
	if (panel !== null) return `${panel[1]?.[0]}xx`;

	// Exact match only. A label that merely contains digits — "2 examples",
	// "v2026-08-27" — is not a status, and neither is a 6xx or a 99.
	const text = element.textContent?.trim() ?? "";
	return BARE_CODE.test(text) ? `${text[0]}xx` : null;
};

const tagStatusCodes = (root: HTMLElement): void => {
	for (const button of root.querySelectorAll("button")) {
		const next = statusClassOf(button);
		if (next === null) continue;
		// Re-scans see the same buttons; writing only on change keeps the pass
		// free and keeps the observer clear of its own mutations.
		if (button.dataset.statusClass === next) continue;
		button.dataset.statusClass = next;
	}
};

/**
 * Returns a ref for the element wrapping the rendered operation. Mount it on a
 * node that remounts per operation, so the observer's lifetime matches the page
 * it watches.
 */
export const useStatusCodeTags = (): RefObject<HTMLElement | null> => {
	const root = useRef<HTMLElement | null>(null);

	useEffect(() => {
		const element = root.current;
		if (element === null) return;

		tagStatusCodes(element);

		// Fumadocs fills the page in several passes — highlighting, the
		// playground — and none of them tell us when they are done. Coalescing to
		// a frame costs one scan per paint instead of one per mutation batch.
		let frame = 0;
		const observer = new MutationObserver(() => {
			if (frame !== 0) return;
			frame = requestAnimationFrame(() => {
				frame = 0;
				tagStatusCodes(element);
			});
		});
		observer.observe(element, { childList: true, subtree: true });

		return () => {
			observer.disconnect();
			if (frame !== 0) cancelAnimationFrame(frame);
		};
	}, []);

	return root;
};
