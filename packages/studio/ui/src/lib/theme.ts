import { useCallback, useEffect, useState } from "react";

export type Theme = "light" | "dark";

const STORAGE_KEY = "senly-studio.theme";

const preferredTheme = (): Theme => {
	const stored = window.localStorage.getItem(STORAGE_KEY);
	if (stored === "light" || stored === "dark") return stored;
	return window.matchMedia("(prefers-color-scheme: dark)").matches
		? "dark"
		: "light";
};

export type ThemeControls = {
	theme: Theme;
	toggleTheme: () => void;
	/** Pick a theme outright — the personalization cards choose, not flip. */
	selectTheme: (next: Theme) => void;
};

export const useTheme = (): ThemeControls => {
	const [theme, setTheme] = useState<Theme>(preferredTheme);

	useEffect(() => {
		// Every surface re-reads its tokens at once; without this, each one's
		// own colour transition plays and the switch smears across 150ms of
		// half-themed controls. Transitions are off for exactly the frame the
		// new tokens land in.
		const freeze = document.createElement("style");
		freeze.textContent = "*,*::before,*::after{transition:none!important}";
		document.head.append(freeze);
		// `@senly/ui` themes off an ancestor attribute; portalled surfaces
		// (dialogs, menus, toasts) mount on <body>, so both nodes carry it.
		document.documentElement.dataset.senlyTheme = theme;
		document.body.dataset.senlyTheme = theme;
		document.documentElement.classList.toggle("dark", theme === "dark");
		window.localStorage.setItem(STORAGE_KEY, theme);
		// Reading layout forces the style recalculation under the freeze.
		void document.body.offsetHeight;
		const frame = requestAnimationFrame(() => freeze.remove());
		return () => {
			cancelAnimationFrame(frame);
			freeze.remove();
		};
	}, [theme]);

	const toggleTheme = useCallback(() => {
		setTheme((current) => (current === "dark" ? "light" : "dark"));
	}, []);

	return { theme, toggleTheme, selectTheme: setTheme };
};
