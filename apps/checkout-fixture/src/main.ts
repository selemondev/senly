import "./styles.css";
import type {
	CheckoutClient,
	CustomerPortalClient,
	StablecoinFamilyClient,
} from "@senly/billing-core";

import { createFixturePortalClient } from "./demo-portal";
import { createFixtureClient } from "./demo-transport";
import { mountReactCheckout, mountReactPortal } from "./react-mount";
import { mountSvelteCheckout, mountSveltePortal } from "./svelte-mount";
import { mountUsageAlerts } from "./usage-alerts";
import { mountVueCheckout, mountVuePortal } from "./vue-mount";
import { createFixtureWallets } from "./wallets";

type Framework = "react" | "vue" | "svelte";
type Screen = "checkout" | "portal" | "usage-alerts";
type Theme = "light" | "dark";

const FRAMEWORKS: readonly { id: Framework; label: string }[] = [
	{ id: "react", label: "React" },
	{ id: "vue", label: "Vue" },
	{ id: "svelte", label: "Svelte" },
];

const SCREENS: readonly { id: Screen; label: string }[] = [
	{ id: "checkout", label: "Checkout" },
	{ id: "portal", label: "Portal" },
	{ id: "usage-alerts", label: "Usage alerts" },
];

function resolveFramework(pathname: string): Framework {
	if (pathname.endsWith("/vue")) return "vue";
	if (pathname.endsWith("/svelte")) return "svelte";
	return "react";
}

function resolveScreen(pathname: string): Screen {
	if (pathname.startsWith("/usage-alerts/")) return "usage-alerts";
	return pathname.startsWith("/portal") ? "portal" : "checkout";
}

function resolveTheme(search: string): Theme {
	const param = new URLSearchParams(search).get("theme");
	return param === "dark" ? "dark" : "light";
}

function applyTheme(theme: Theme) {
	document.documentElement.dataset.senlyTheme = theme;
	document.documentElement.classList.toggle("dark", theme === "dark");
}

function mountCheckout(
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

function mountPortal(
	framework: Framework,
	stage: HTMLElement,
	client: CustomerPortalClient,
): () => void {
	if (framework === "vue")
		return mountVuePortal(stage, client, fixtureWallets.wallets);
	if (framework === "svelte")
		return mountSveltePortal(stage, client, fixtureWallets.wallets);
	return mountReactPortal(stage, client, fixtureWallets.wallets);
}

const fixtureWallets = createFixtureWallets(window.location.search);

const app = document.getElementById("app");
if (app) {
	const shell = document.createElement("main");
	shell.className = "fixture-shell";
	const heading = document.createElement("h1");
	heading.className = "senly-customer-portal__sr-only";
	const nav = document.createElement("nav");
	nav.className = "fixture-nav";
	nav.setAttribute("aria-label", "Framework");
	const stage = document.createElement("div");
	stage.className = "fixture-stage";
	shell.append(heading);
	if (!new URLSearchParams(window.location.search).has("preview"))
		shell.append(nav);
	shell.append(stage);
	app.append(shell);

	let activeFramework = resolveFramework(window.location.pathname);
	let activeScreen = resolveScreen(window.location.pathname);
	let activeTheme = resolveTheme(window.location.search);
	let activeClient: { destroy(): void } | null = null;
	let activeUnmount: (() => void) | null = null;

	const buttons = new Map<Framework, HTMLButtonElement>();
	const screenButtons = new Map<Screen, HTMLButtonElement>();
	const themeButton = document.createElement("button");
	themeButton.type = "button";

	function syncTheme(theme: Theme) {
		activeTheme = theme;
		applyTheme(theme);
		themeButton.textContent = theme === "dark" ? "Light theme" : "Dark theme";
		themeButton.setAttribute("aria-pressed", String(theme === "dark"));
	}

	function render() {
		activeUnmount?.();
		activeClient?.destroy();
		activeClient = null;
		stage.innerHTML = "";
		heading.textContent =
			activeScreen === "portal"
				? "Customer portal"
				: activeScreen === "usage-alerts"
					? "Usage alerts"
					: "Checkout";
		const { search } = window.location;
		if (activeScreen === "usage-alerts") {
			activeUnmount = mountUsageAlerts(activeFramework, stage, search);
		} else if (activeScreen === "portal") {
			const client = createFixturePortalClient(search, (invoice) =>
				createFixtureClient(search, fixtureWallets.log, false, invoice),
			);
			activeClient = client;
			activeUnmount = mountPortal(activeFramework, stage, client);
		} else {
			const client = createFixtureClient(
				search,
				fixtureWallets.log,
				fixtureWallets.wallets.length > 0,
			);
			activeClient = client;
			activeUnmount = mountCheckout(
				activeFramework,
				stage,
				client,
				fixtureWallets.wallets,
			);
		}
		for (const [id, button] of buttons) {
			button.setAttribute("aria-pressed", String(id === activeFramework));
		}
		for (const [id, button] of screenButtons) {
			button.setAttribute("aria-pressed", String(id === activeScreen));
		}
		const path =
			activeScreen === "checkout"
				? `/${activeFramework}`
				: `/${activeScreen}/${activeFramework}`;
		if (window.location.pathname !== path) {
			window.history.replaceState(null, "", `${path}${window.location.search}`);
		}
	}

	for (const entry of FRAMEWORKS) {
		const button = document.createElement("button");
		button.type = "button";
		button.textContent = entry.label;
		button.addEventListener("click", () => {
			activeFramework = entry.id;
			render();
		});
		buttons.set(entry.id, button);
		nav.append(button);
	}

	for (const entry of SCREENS) {
		const button = document.createElement("button");
		button.type = "button";
		button.textContent = entry.label;
		button.addEventListener("click", () => {
			activeScreen = entry.id;
			render();
		});
		screenButtons.set(entry.id, button);
		nav.append(button);
	}

	themeButton.addEventListener("click", () =>
		syncTheme(activeTheme === "dark" ? "light" : "dark"),
	);
	nav.append(themeButton);

	syncTheme(activeTheme);
	render();
}
