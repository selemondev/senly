import { type RefObject, useEffect, useRef } from "react";

const TAB_PANEL_CODE = /-content-([1-5]\d{2})$/;
const BARE_CODE = /^[1-5]\d{2}$/;

const statusClassOf = (element: Element): string | null => {
	const controls = element.getAttribute("aria-controls");
	const panel = controls === null ? null : TAB_PANEL_CODE.exec(controls);
	if (panel !== null) return `${panel[1]?.[0]}xx`;

	const text = element.textContent?.trim() ?? "";
	return BARE_CODE.test(text) ? `${text[0]}xx` : null;
};

const tagStatusCodes = (root: HTMLElement): void => {
	for (const button of root.querySelectorAll("button")) {
		const next = statusClassOf(button);
		if (next === null) continue;
		if (button.dataset.statusClass === next) continue;
		button.dataset.statusClass = next;
	}
};

export const useStatusCodeTags = (): RefObject<HTMLElement | null> => {
	const root = useRef<HTMLElement | null>(null);

	useEffect(() => {
		const element = root.current;
		if (element === null) return;

		tagStatusCodes(element);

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
