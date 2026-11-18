"use client";

import { useEffect } from "react";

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
		observer.observe(root);
		window.addEventListener("resize", update);
		return () => {
			observer.disconnect();
			window.removeEventListener("resize", update);
		};
	}, []);
	return null;
}
