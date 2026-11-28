import "./styles.css";
import type {
	CheckoutClient,
	StablecoinFamilyClient,
} from "@senly/billing-core";

import { createFixtureClient } from "./demo-transport";
import { mountReactCheckout } from "./react-mount";
import { mountSvelteCheckout } from "./svelte-mount";
import { mountVueCheckout } from "./vue-mount";
import { createFixtureWallets } from "./wallets";

type Framework = "react" | "vue" | "svelte";
type Theme = "light" | "dark";

const FRAMEWORKS: readonly { id: Framework; label: string }[] = [
	{ id: "react", label: "React" },
	{ id: "vue", label: "Vue" },
	{ id: "svelte", label: "Svelte" },
];

function resolveFramework(pathname: string): Framework {
	if (pathname.endsWith("/vue")) return "vue";
	if (pathname.endsWith("/svelte")) return "svelte";
	return "react";
}

function resolveTheme(search: string): Theme {
	const param = new URLSearchParams(search).get("theme");
	return param === "dark" ? "dark" : "light";
}

function applyTheme(theme: Theme) {
	document.documentElement.dataset.senlyTheme = theme;
	document.documentElement.classList.toggle("dark", theme === "dark");
}

function mountFramework(
	framework: Framework,
	stage: HTMLElement,
	client: CheckoutClient,
	wallets: readonly StablecoinFamilyClient[],
): () => void {
	if (framework === "vue") return mountVueCheckout(stage, client, wallets);
	if (framework === "svelte")
		return mountSvelteCheckout(stage, client, wallets);
	return mountReactCheckout(stage, client, wallets);
}

const fixtureWallets = createFixtureWallets(window.location.search);

const app = document.getElementById("app");
if (app) {
	const shell = document.createElement("main");
	shell.className = "fixture-shell";
	const nav = document.createElement("nav");
	nav.className = "fixture-nav";
	nav.setAttribute("aria-label", "Framework");
	const stage = document.createElement("div");
	stage.className = "fixture-stage";
	shell.append(nav, stage);
	app.append(shell);

	let activeFramework = resolveFramework(window.location.pathname);
	let activeTheme = resolveTheme(window.location.search);
	let activeClient: CheckoutClient | null = null;
	let activeUnmount: (() => void) | null = null;

	const buttons = new Map<Framework, HTMLButtonElement>();
	const themeButton = document.createElement("button");
	themeButton.type = "button";

	function syncTheme(theme: Theme) {
		activeTheme = theme;
		applyTheme(theme);
		themeButton.textContent = theme === "dark" ? "Light theme" : "Dark theme";
		themeButton.setAttribute("aria-pressed", String(theme === "dark"));
	}

	function select(framework: Framework) {
		activeFramework = framework;
		activeUnmount?.();
		activeClient?.destroy();
		stage.innerHTML = "";
		activeClient = createFixtureClient(
			window.location.search,
			fixtureWallets.log,
			fixtureWallets.wallets.length > 0,
		);
		activeUnmount = mountFramework(
			framework,
			stage,
			activeClient,
			fixtureWallets.wallets,
		);
		for (const [id, button] of buttons) {
			button.setAttribute("aria-pressed", String(id === activeFramework));
		}
		const targetPath = `/${framework}${window.location.search}`;
		if (window.location.pathname !== `/${framework}`) {
			window.history.replaceState(null, "", targetPath);
		}
	}

	for (const entry of FRAMEWORKS) {
		const button = document.createElement("button");
		button.type = "button";
		button.textContent = entry.label;
		button.addEventListener("click", () => select(entry.id));
		buttons.set(entry.id, button);
		nav.append(button);
	}

	themeButton.addEventListener("click", () =>
		syncTheme(activeTheme === "dark" ? "light" : "dark"),
	);
	nav.append(themeButton);

	syncTheme(activeTheme);
	select(activeFramework);
}
