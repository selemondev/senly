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
	/** The personalization cards pick a theme rather than flip it. */
	selectTheme: (next: Theme) => void;
};

export const useTheme = (): ThemeControls => {
	const [theme, setTheme] = useState<Theme>(preferredTheme);

	useEffect(() => {
		// Transitions are off for the one frame the new tokens land in, so the switch never smears across half-themed controls.
		const freeze = document.createElement("style");
		freeze.textContent = "*,*::before,*::after{transition:none!important}";
		document.head.append(freeze);
		// Portalled surfaces mount on <body>, so both it and <html> carry the theme attribute.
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
