import { Button } from "@senly/ui/button";
import { Toaster } from "@senly/ui/toast";
import { useEffect, useState } from "react";

import { Panel, Section } from "./harness";
import { FormsSections } from "./sections/forms";
import { OverlaysNavSections } from "./sections/overlays";
import { SurfacesSections } from "./sections/surfaces";
import type { Swatch } from "./tokens";
import { senlyBranding, senlyPalette } from "./tokens";

type Mode = "light" | "dark" | "split";

const MODES: { value: Mode; label: string }[] = [
	{ value: "light", label: "Light" },
	{ value: "dark", label: "Dark" },
	{ value: "split", label: "A/B split" },
];

function SwatchGrid({ swatches }: { swatches: Swatch[] }) {
	return (
		<div className="pg-swatches">
			{swatches.map((swatch) => (
				<div className="pg-swatch" key={swatch.name}>
					<span
						className="pg-swatch-chip"
						style={{ background: swatch.value }}
					/>
					<span className="pg-swatch-name">{swatch.name}</span>
					<code className="pg-swatch-value">{swatch.value}</code>
				</div>
			))}
		</div>
	);
}

/** The full component tree. Rendered once per pane so light and dark stay identical. */
function Showcase() {
	return (
		<>
			<FormsSections />
			<SurfacesSections />
			<OverlaysNavSections />
			<Section
				title="Design tokens"
				description="The Senly palette, anchored on #ff5800."
			>
				<Panel label="Senly">
					<SwatchGrid swatches={senlyPalette} />
				</Panel>
				<Panel
					label={`Senly branding · confidence ${Math.round(senlyBranding.overallConfidence * 100)}%`}
				>
					<SwatchGrid swatches={senlyBranding.swatches} />
				</Panel>
			</Section>
		</>
	);
}

function Pane({ theme }: { theme: "light" | "dark" }) {
	return (
		<div
			className={theme === "dark" ? "pg-pane dark" : "pg-pane"}
			data-senly-theme={theme}
		>
			<div className="pg-pane-label">{theme}</div>
			<main className="pg-main">
				<Showcase />
			</main>
		</div>
	);
}

/**
 * Base UI portals (menus, dialogs, toasts) mount on <body>, outside the panes.
 * Theme <body> after whichever pane the user last touched so portaled surfaces
 * follow it; the light pane re-asserts its palette via data-senly-theme="light".
 */
function usePortalThemeFollowsPane(mode: Mode) {
	useEffect(() => {
		const body = document.body;
		const apply = (theme: string) => {
			body.dataset.senlyTheme = theme;
		};
		if (mode !== "split") {
			apply(mode);
			return () => {
				delete body.dataset.senlyTheme;
			};
		}
		const onInteract = (event: Event) => {
			const pane = (event.target as Element | null)?.closest?.(
				"[data-senly-theme]",
			);
			if (pane instanceof HTMLElement && pane.dataset.senlyTheme) {
				apply(pane.dataset.senlyTheme);
			}
		};
		document.addEventListener("pointerover", onInteract, true);
		document.addEventListener("pointerdown", onInteract, true);
		document.addEventListener("focusin", onInteract, true);
		return () => {
			document.removeEventListener("pointerover", onInteract, true);
			document.removeEventListener("pointerdown", onInteract, true);
			document.removeEventListener("focusin", onInteract, true);
			delete body.dataset.senlyTheme;
		};
	}, [mode]);
}

export function App() {
	const [mode, setMode] = useState<Mode>("split");
	usePortalThemeFollowsPane(mode);

	return (
		<div className={mode === "dark" ? "pg-root dark" : "pg-root"}>
			<Toaster />
			<header className="pg-header">
				<div className="pg-brand">
					<span className="pg-brand-mark" />
					<div>
						<h1 className="pg-title">Senly UI Playground</h1>
						<p className="pg-subtitle">
							Senly design system · brand <code>#ff5800</code> · every
							component, light and dark side by side
						</p>
					</div>
				</div>
				<div className="pg-mode" role="group" aria-label="Theme mode">
					{MODES.map((item) => (
						<Button
							key={item.value}
							size="sm"
							variant={mode === item.value ? "default" : "outline"}
							aria-pressed={mode === item.value}
							onClick={() => setMode(item.value)}
						>
							{item.label}
						</Button>
					))}
				</div>
			</header>

			{mode === "split" ? (
				<div className="pg-split">
					<Pane theme="light" />
					<Pane theme="dark" />
				</div>
			) : (
				<Pane theme={mode} />
			)}
		</div>
	);
}
