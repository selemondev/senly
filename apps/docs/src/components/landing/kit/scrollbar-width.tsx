"use client";

import { useEffect } from "react";

/**
 * Exposes how much wider `100vw` is than the visible viewport as `--scrollbar-width`, so full-bleed bands span it exactly.
 * Measured, not assumed: under html's `scrollbar-gutter: stable`, Chrome 145+ already excludes a classic scrollbar
 * from `100vw` while other engines still include it.
 */
export function ScrollbarWidth() {
	useEffect(() => {
		const root = document.documentElement;
		const probe = document.createElement("div");
		probe.setAttribute("aria-hidden", "true");
		probe.style.cssText =
			"position:fixed;top:0;left:0;width:100vw;height:0;visibility:hidden;pointer-events:none";
		document.body.appendChild(probe);
		const update = () =>
			root.style.setProperty(
				"--scrollbar-width",
				`${Math.max(0, probe.getBoundingClientRect().width - root.clientWidth)}px`,
			);
		update();
		const observer = new ResizeObserver(update);
		observer.observe(root);
		window.addEventListener("resize", update);
		return () => {
			observer.disconnect();
			window.removeEventListener("resize", update);
			probe.remove();
		};
	}, []);
	return null;
}
