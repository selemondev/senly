import { type RefObject, useEffect, useRef } from "react";

// Fumadocs colours every status the same and has no per-status hook, so tag buttons from the DOM for `styles.css`.

// Response tabs name their panel `…-content-200`; the Response Body trigger has the code only as text.
const TAB_PANEL_CODE = /-content-([1-5]\d{2})$/;
const BARE_CODE = /^[1-5]\d{2}$/;

const statusClassOf = (element: Element): string | null => {
	const controls = element.getAttribute("aria-controls");
	const panel = controls === null ? null : TAB_PANEL_CODE.exec(controls);
	if (panel !== null) return `${panel[1]?.[0]}xx`;

	// Exact match only, so labels like "2 examples" or "v2026-08-27" aren't read as statuses.
	const text = element.textContent?.trim() ?? "";
	return BARE_CODE.test(text) ? `${text[0]}xx` : null;
};

const tagStatusCodes = (root: HTMLElement): void => {
	for (const button of root.querySelectorAll("button")) {
		const next = statusClassOf(button);
		if (next === null) continue;
		// Write only on change so the observer doesn't react to its own mutations.
		if (button.dataset.statusClass === next) continue;
		button.dataset.statusClass = next;
	}
};

/** Mount on a node that remounts per operation so the observer lives as long as its page. */
export const useStatusCodeTags = (): RefObject<HTMLElement | null> => {
	const root = useRef<HTMLElement | null>(null);

	useEffect(() => {
		const element = root.current;
		if (element === null) return;

		tagStatusCodes(element);

		// Fumadocs renders in several passes with no done signal, so rescan at most once per frame.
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
