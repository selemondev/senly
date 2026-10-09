"use client";

import {
	type AnimationEvent,
	type CSSProperties,
	type KeyboardEvent,
	type PointerEvent,
	type ReactNode,
	useId,
	useLayoutEffect,
	useRef,
	useState,
} from "react";

import { usePlayback } from "../landing/kit/client";
import { cn } from "../landing/kit/cn";
import { FrameDots } from "../landing/kit/frame";
import { CheckoutDemo } from "./checkout-demo";
import { ThemeCssCode } from "./theme-css-panel";
import {
	MODES,
	type Preset,
	PRESETS,
	type ThemeMode,
	themeVars,
} from "./theme-palette";

// Faces the presets name that the site doesn't load already (Inter and Geist come with app.css).
import "@fontsource-variable/dm-sans";
import "@fontsource-variable/ibm-plex-sans";

import "./theme-showcase.css";

type View = "preview" | "css";

const SEGMENTS =
	"flex items-stretch gap-1 rounded-xl border border-fd-border bg-fd-card p-1";

const SEGMENT =
	"relative inline-flex min-h-10 cursor-pointer items-center justify-center gap-2 rounded-lg px-3 text-sm font-medium whitespace-nowrap transition-colors has-[:focus-visible]:outline-2 has-[:focus-visible]:-outline-offset-2 has-[:focus-visible]:outline-brand motion-reduce:transition-none";

const SEGMENT_ON = "bg-fd-muted text-fd-foreground";
const SEGMENT_OFF = "text-fd-muted-foreground hover:text-fd-foreground";

const PAGE_ICON = (
	<svg
		aria-hidden="true"
		viewBox="0 0 16 16"
		className="size-3.5 shrink-0"
		fill="none"
		stroke="currentColor"
		strokeWidth="1.5"
		strokeLinejoin="round"
	>
		<circle cx="8" cy="8" r="5.75" />
		<path d="M2.25 8h11.5M8 2.25c1.6 1.7 2.4 3.6 2.4 5.75S9.6 12.05 8 13.75C6.4 12.05 5.6 10.15 5.6 8S6.4 3.95 8 2.25Z" />
	</svg>
);

const FILE_ICON = (
	<svg
		aria-hidden="true"
		viewBox="0 0 16 16"
		className="size-3.5 shrink-0"
		fill="none"
		stroke="currentColor"
		strokeWidth="1.5"
		strokeLinejoin="round"
	>
		<path d="M4 1.75h5.25L12.5 5v9.25H4z" />
		<path d="M9 1.75V5.25h3.5" />
	</svg>
);

const VIEWS: readonly {
	id: View;
	label: string;
	icon: ReactNode;
	mono?: true;
}[] = [
	{ id: "preview", label: "acme.dev/checkout", icon: PAGE_ICON },
	{ id: "css", label: "theme.css", icon: FILE_ICON, mono: true },
];

/**
 * Four brand presets restyle one live checkout inside a window whose second tab shows the CSS.
 * While the section is on screen the presets take turns; hovering the checkout or using a preset
 * or mode control stops that for good.
 */
export function ThemeShowcase() {
	const name = useId();
	const baseId = useId();
	const rootRef = useRef<HTMLDivElement>(null);
	const pageRef = useRef<HTMLDivElement>(null);
	const tabRefs = useRef<(HTMLButtonElement | null)[]>([]);
	const [index, setIndex] = useState(0);
	const [mode, setMode] = useState<ThemeMode>("light");
	const [view, setView] = useState<View>("preview");
	const [stopped, setStopped] = useState(false);
	const { active: onScreen, reduced } = usePlayback(rootRef);
	const playing = onScreen && !reduced && !stopped;
	const preset: Preset = PRESETS[index] ?? PRESETS[0];

	// A mode switch lands at once: transitions are off for the frame the new tokens apply in.
	useLayoutEffect(() => {
		const node = pageRef.current;
		if (!node) return;
		node.dataset.switching = "";
		void node.offsetHeight;
		const frame = requestAnimationFrame(() => delete node.dataset.switching);
		return () => cancelAnimationFrame(frame);
	}, [mode]);

	// Faces differ in width, so one preset can wrap a line the others don't. The window keeps the
	// tallest height seen at the current width, so switching presets never moves the page.
	useLayoutEffect(() => {
		const page = pageRef.current;
		const body = page?.parentElement;
		if (!page || !body) return;
		let width = 0;
		let tallest = 0;
		const observer = new ResizeObserver(() => {
			if (page.offsetWidth !== width) {
				width = page.offsetWidth;
				tallest = 0;
				body.style.minHeight = "";
			}
			if (page.offsetHeight <= tallest) return;
			tallest = page.offsetHeight;
			body.style.minHeight = `${tallest}px`;
		});
		observer.observe(page);
		return () => observer.disconnect();
	}, []);

	const vars = themeVars(preset, mode);
	// SAFETY: custom property names are valid style keys; React passes them through setProperty.
	const style = Object.fromEntries(
		vars.map(([property, value]) => [
			property.replace("--senly-", "--theme-showcase-"),
			value,
		]),
	) as CSSProperties;

	const stop = () => setStopped(true);

	function onProgressEnd(event: AnimationEvent) {
		if (event.target !== event.currentTarget) return;
		setIndex((value) => (value + 1) % PRESETS.length);
	}

	// React delivers pointer events from portals (the network dropdown) as if they came from inside
	// the page, so only a pointer really over the page counts.
	function onPagePointer(event: PointerEvent) {
		const { target } = event;
		if (!(target instanceof Node) || !pageRef.current?.contains(target)) return;
		if (event.type === "pointerenter" && event.pointerType !== "mouse") return;
		stop();
	}

	function onTabKeyDown(event: KeyboardEvent<HTMLDivElement>) {
		const current = VIEWS.findIndex((entry) => entry.id === view);
		const last = VIEWS.length - 1;
		const target =
			event.key === "ArrowRight"
				? current === last
					? 0
					: current + 1
				: event.key === "ArrowLeft"
					? current === 0
						? last
						: current - 1
					: event.key === "Home"
						? 0
						: event.key === "End"
							? last
							: null;
		if (target === null) return;
		const next = VIEWS[target];
		if (!next) return;
		event.preventDefault();
		setView(next.id);
		tabRefs.current[target]?.focus();
	}

	return (
		<div ref={rootRef} className="flex flex-col gap-6">
			<div onFocus={stop} className="flex flex-wrap items-center gap-3">
				<fieldset className="w-full min-w-0 sm:w-auto">
					<legend className="sr-only">Brand preset</legend>
					<div className={cn(SEGMENTS, "grid grid-cols-2 sm:flex")}>
						{PRESETS.map((option, position) => {
							const selected = position === index;
							return (
								<label
									key={option.id}
									className={cn(SEGMENT, selected ? SEGMENT_ON : SEGMENT_OFF)}
								>
									<input
										type="radio"
										name={`${name}-preset`}
										value={option.id}
										checked={selected}
										onChange={() => {
											stop();
											setIndex(position);
										}}
										className="sr-only"
									/>
									<span
										aria-hidden="true"
										className="size-3 shrink-0 rounded-full shadow-[inset_0_0_0_1px_rgb(0_0_0/0.12)]"
										style={{ backgroundColor: option.brand }}
									/>
									{option.name}
									{selected && playing ? (
										<span
											key={option.id}
											aria-hidden="true"
											onAnimationEnd={onProgressEnd}
											className="theme-showcase__progress absolute inset-x-3 bottom-1 h-0.5 rounded-full bg-fd-foreground"
										/>
									) : null}
								</label>
							);
						})}
					</div>
				</fieldset>
				<fieldset>
					<legend className="sr-only">Colour mode</legend>
					<div className={SEGMENTS}>
						{MODES.map((option) => (
							<label
								key={option.value}
								className={cn(
									SEGMENT,
									option.value === mode ? SEGMENT_ON : SEGMENT_OFF,
								)}
							>
								<input
									type="radio"
									name={`${name}-mode`}
									value={option.value}
									checked={option.value === mode}
									onChange={() => {
										stop();
										setMode(option.value);
									}}
									className="sr-only"
								/>
								{option.label}
							</label>
						))}
					</div>
				</fieldset>
			</div>
			<div className="min-w-0 overflow-hidden rounded-2xl border border-fd-border bg-fd-card">
				<div className="flex h-11 items-stretch gap-4 border-b border-fd-border pl-4 text-fd-muted-foreground">
					<span className="hidden items-center sm:flex">
						<FrameDots />
					</span>
					<div
						role="tablist"
						aria-label="Checkout preview and theme CSS"
						onKeyDown={onTabKeyDown}
						className="flex min-w-0"
					>
						{VIEWS.map((entry, position) => {
							const selected = entry.id === view;
							return (
								<button
									key={entry.id}
									ref={(node) => {
										tabRefs.current[position] = node;
									}}
									id={`${baseId}-tab-${entry.id}`}
									type="button"
									role="tab"
									aria-selected={selected}
									aria-controls={`${baseId}-panel-${entry.id}`}
									tabIndex={selected ? 0 : -1}
									onClick={() => setView(entry.id)}
									className={cn(
										"relative inline-flex min-w-0 items-center gap-2 px-3 text-xs whitespace-nowrap transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-brand motion-reduce:transition-none",
										entry.mono && "font-mono",
										selected
											? "text-fd-foreground"
											: "hover:text-fd-foreground",
									)}
								>
									{entry.icon}
									<span translate="no" className="truncate">
										{entry.label}
									</span>
									{selected ? (
										<span
											aria-hidden="true"
											className="absolute inset-x-3 bottom-0 h-px bg-brand"
										/>
									) : null}
								</button>
							);
						})}
					</div>
				</div>
				{/* Both views share one grid cell, so the window keeps the preview's height on either tab. */}
				<div className="grid">
					<div
						ref={pageRef}
						id={`${baseId}-panel-preview`}
						role="tabpanel"
						aria-labelledby={`${baseId}-tab-preview`}
						data-senly-theme={mode}
						style={style}
						onPointerEnter={onPagePointer}
						onPointerDown={onPagePointer}
						onFocus={stop}
						className={cn(
							"theme-showcase__page col-start-1 row-start-1 min-w-0",
							view !== "preview" && "invisible",
						)}
					>
						<div aria-hidden="true" className="theme-showcase__nav">
							<span className="theme-showcase__brand">
								{ACME_MARK}
								Acme
							</span>
						</div>
						<div className="px-4 py-8 sm:px-8">
							<CheckoutDemo />
						</div>
					</div>
					<div
						id={`${baseId}-panel-css`}
						role="tabpanel"
						aria-labelledby={`${baseId}-tab-css`}
						className={cn(
							"col-start-1 row-start-1 min-h-0 min-w-0",
							view !== "css" && "invisible",
						)}
					>
						<ThemeCssCode mode={mode} vars={vars} />
					</div>
				</div>
			</div>
		</div>
	);
}

const ACME_MARK = (
	<svg
		aria-hidden="true"
		viewBox="0 0 20 20"
		className="theme-showcase__mark"
		fill="currentColor"
	>
		<path d="M10 2.5 18 17.5H2z" />
	</svg>
);
