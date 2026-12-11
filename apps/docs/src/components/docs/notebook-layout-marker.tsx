"use client";

import { useEffect, useLayoutEffect } from "react";

const useIsomorphicLayoutEffect =
	typeof window !== "undefined" ? useLayoutEffect : useEffect;

export function NotebookLayoutMarker() {
	useIsomorphicLayoutEffect(() => {
		document.documentElement.setAttribute("data-notebook-layout", "");
		return () => {
			document.documentElement.removeAttribute("data-notebook-layout");
		};
	}, []);

	return null;
}
