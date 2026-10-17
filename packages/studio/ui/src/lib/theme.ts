import { useCallback, useEffect, useState } from "react";

export type Theme = "light" | "dark";

const STORAGE_KEY = "senly-studio.theme";

export const preferredTheme = (): Theme => {
	const stored = window.localStorage.getItem(STORAGE_KEY);
	if (stored === "light" || stored === "dark") return stored;
	return window.matchMedia("(prefers-color-scheme: dark)").matches
		? "dark"
		: "light";
};

export const applyTheme = (theme: Theme): void => {
	document.documentElement.dataset.senlyTheme = theme;
	document.body.dataset.senlyTheme = theme;
	document.documentElement.classList.toggle("dark", theme === "dark");
};

export type ThemeControls = {
	theme: Theme;
	toggleTheme: () => void;
	selectTheme: (next: Theme) => void;
};

export const useTheme = (): ThemeControls => {
	const [theme, setTheme] = useState<Theme>(preferredTheme);

	useEffect(() => {
		window.localStorage.setItem(STORAGE_KEY, theme);
		if (document.documentElement.dataset.senlyTheme === theme) return;
		const freeze = document.createElement("style");
		freeze.textContent = "*,*::before,*::after{transition:none!important}";
		document.head.append(freeze);
		applyTheme(theme);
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
