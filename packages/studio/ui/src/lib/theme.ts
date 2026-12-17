import { useCallback, useEffect, useState, useSyncExternalStore } from "react";

export type Theme = "light" | "dark";

export type ThemePreference = Theme | "system";

const STORAGE_KEY = "senly-studio.theme";

const DARK_QUERY = "(prefers-color-scheme: dark)";

const storedPreference = (): ThemePreference => {
	const stored = window.localStorage.getItem(STORAGE_KEY);
	return stored === "light" || stored === "dark" ? stored : "system";
};

const systemTheme = (): Theme =>
	window.matchMedia(DARK_QUERY).matches ? "dark" : "light";

const subscribeSystem = (onChange: () => void): (() => void) => {
	const query = window.matchMedia(DARK_QUERY);
	query.addEventListener("change", onChange);
	return () => query.removeEventListener("change", onChange);
};

const resolve = (preference: ThemePreference): Theme =>
	preference === "system" ? systemTheme() : preference;

export const preferredTheme = (): Theme => resolve(storedPreference());

export const applyTheme = (theme: Theme): void => {
	document.documentElement.dataset.senlyTheme = theme;
	document.body.dataset.senlyTheme = theme;
	document.documentElement.classList.toggle("dark", theme === "dark");
};

export type ThemeControls = {
	theme: Theme;
	preference: ThemePreference;
	toggleTheme: () => void;
	selectTheme: (next: ThemePreference) => void;
};

export const useTheme = (): ThemeControls => {
	const [preference, setPreference] =
		useState<ThemePreference>(storedPreference);
	const system = useSyncExternalStore(
		subscribeSystem,
		systemTheme,
		(): Theme => "light",
	);
	const theme = preference === "system" ? system : preference;

	useEffect(() => {
		window.localStorage.setItem(STORAGE_KEY, preference);
	}, [preference]);

	useEffect(() => {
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
		setPreference((current) =>
			resolve(current) === "dark" ? "light" : "dark",
		);
	}, []);

	return { theme, preference, toggleTheme, selectTheme: setPreference };
};
