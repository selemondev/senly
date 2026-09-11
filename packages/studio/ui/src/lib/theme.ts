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
		// `@senly/ui` themes off an ancestor attribute; portalled surfaces
		// (dialogs, menus, toasts) mount on <body>, so both nodes carry it.
		document.documentElement.dataset.senlyTheme = theme;
		document.body.dataset.senlyTheme = theme;
		document.documentElement.classList.toggle("dark", theme === "dark");
		window.localStorage.setItem(STORAGE_KEY, theme);
	}, [theme]);

	const toggleTheme = useCallback(() => {
		setTheme((current) => (current === "dark" ? "light" : "dark"));
	}, []);

	return { theme, toggleTheme, selectTheme: setTheme };
};
