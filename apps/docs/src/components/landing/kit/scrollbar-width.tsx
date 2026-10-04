"use client";

import { useEffect } from "react";

/**
 * Exposes the scrollbar width as `--scrollbar-width` so full-bleed bands centre on the visible viewport.
 * Measured against body: html reserves a stable scrollbar gutter, so its clientWidth reports the full viewport.
 */
export function ScrollbarWidth() {
	useEffect(() => {
		const root = document.documentElement;
		const update = () =>
			root.style.setProperty(
				"--scrollbar-width",
				`${Math.max(0, window.innerWidth - document.body.clientWidth)}px`,
			);
		update();
		const observer = new ResizeObserver(update);
		observer.observe(document.body);
		window.addEventListener("resize", update);
		return () => {
			observer.disconnect();
			window.removeEventListener("resize", update);
		};
	}, []);
	return null;
}
