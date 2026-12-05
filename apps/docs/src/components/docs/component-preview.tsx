"use client";

import { Check, Copy, Moon, RotateCcw, Sun } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { type ReactNode, useId, useState, useSyncExternalStore } from "react";

import { DISPLAY_PREVIEWS } from "./previews/display-previews";
import { FORM_PREVIEWS } from "./previews/form-previews";
import { NAVIGATION_PREVIEWS } from "./previews/navigation-previews";
import { OVERLAY_PREVIEWS } from "./previews/overlay-previews";
import { PATTERN_PREVIEWS } from "./previews/pattern-previews";
import {
	PLAYGROUND_REGISTRY,
	type PlaygroundSpec,
} from "./previews/playgrounds";

export type PreviewComponent = () => ReactNode;

const PREVIEW_REGISTRY = {
	...FORM_PREVIEWS,
	...OVERLAY_PREVIEWS,
	...NAVIGATION_PREVIEWS,
	...DISPLAY_PREVIEWS,
	...PATTERN_PREVIEWS,
} satisfies Record<string, PreviewComponent>;

const PREVIEW_LOOKUP = new Map<string, PreviewComponent>(
	Object.entries(PREVIEW_REGISTRY),
);
const PLAYGROUND_LOOKUP = new Map<string, PlaygroundSpec>(
	Object.entries(PLAYGROUND_REGISTRY),
);

type SurfaceTheme = "inherit" | "light" | "dark";

const subscribePageTheme = (onChange: () => void) => {
	const observer = new MutationObserver(onChange);
	observer.observe(document.documentElement, {
		attributes: true,
		attributeFilter: ["class"],
	});
	return () => observer.disconnect();
};

const readPageTheme = () =>
	document.documentElement.classList.contains("dark") ? "dark" : "light";

const usePageTheme = () =>
	useSyncExternalStore(subscribePageTheme, readPageTheme, () => "light");

const SPRING = {
	type: "spring",
	stiffness: 520,
	damping: 36,
	mass: 0.8,
} as const;

const EASE_OUT = [0.22, 1, 0.36, 1] as const;

function SurfaceThemePills({
	theme,
	onChange,
}: {
	theme: SurfaceTheme;
	onChange: (next: SurfaceTheme) => void;
}) {
	const groupId = useId();
	const pageTheme = usePageTheme();
	const effective = theme === "inherit" ? pageTheme : theme;
	return (
		<div
			className="senly-showcase-segmented"
			role="group"
			aria-label="Preview theme"
		>
			{(
				[
					{ key: "light", label: "Light surface", Icon: Sun },
					{ key: "dark", label: "Dark surface", Icon: Moon },
				] as const
			).map(({ key, label, Icon }) => {
				const active = effective === key;
				return (
					<button
						key={key}
						type="button"
						onClick={() => onChange(key === pageTheme ? "inherit" : key)}
						title={label}
						aria-label={label}
						aria-pressed={active}
						className={`relative z-0 inline-flex size-7 items-center justify-center rounded-full border-0 transition-colors duration-200 active:scale-95 ${
							active
								? "text-fd-foreground"
								: "text-fd-muted-foreground hover:text-fd-foreground"
						}`}
					>
						{active ? (
							<motion.span
								layoutId={`surface-pill-${groupId}`}
								transition={SPRING}
								className="absolute inset-0 -z-10 rounded-full bg-white shadow-[0_1px_3px_rgb(0_0_0/8%),inset_0_0_0_1px_rgb(0_0_0/7%)] dark:bg-white/14 dark:shadow-[0_1px_3px_rgb(0_0_0/28%),inset_0_0_0_1px_rgb(255_255_255/12%)]"
							/>
						) : null}
						<Icon className="size-3.5" aria-hidden="true" />
					</button>
				);
			})}
		</div>
	);
}

function ResetPillButton({
	onReset,
	label = "Reset preview",
}: {
	onReset: () => void;
	label?: string;
}) {
	const [justReset, setJustReset] = useState(false);

	function handleClick() {
		onReset();
		setJustReset(true);
		setTimeout(() => setJustReset(false), 700);
	}

	return (
		<button
			type="button"
			onClick={handleClick}
			title={label}
			aria-label={label}
			className="senly-showcase-pill-btn"
		>
			<span className="senly-icon-morph">
				<span data-visible={String(!justReset)}>
					<RotateCcw className="size-3.5" aria-hidden="true" />
				</span>
				<span data-visible={String(justReset)}>
					<Check className="size-3.5 text-emerald-500" aria-hidden="true" />
				</span>
			</span>
		</button>
	);
}

function surfaceAttributes(theme: SurfaceTheme) {
	if (theme === "light") {
		return {
			"data-senly-theme": "light",
			"data-theme": "light",
			"data-surface": "light",
			className: "light",
		};
	}
	if (theme === "dark") {
		return {
			"data-senly-theme": "dark",
			"data-theme": "dark",
			"data-surface": "dark",
			className: "dark",
		};
	}
	return { className: "" };
}

export interface ComponentPreviewProps {
	name: string;
	title?: string;
	description?: string;
	align?: "center" | "start";
	flush?: boolean;
	pattern?: boolean;
}

export function ComponentPreview({
	name,
	title,
	description,
	align = "center",
	flush = false,
}: ComponentPreviewProps) {
	const [resetKey, setResetKey] = useState(0);
	const [surfaceTheme, setSurfaceTheme] = useState<SurfaceTheme>("inherit");
	const Demo = PREVIEW_LOOKUP.get(name);

	if (!Demo) {
		return null;
	}

	const surface = surfaceAttributes(surfaceTheme);

	return (
		<article className="senly-showcase-shell not-prose my-7">
			<div
				data-senly-theme={surface["data-senly-theme"]}
				data-theme={surface["data-theme"]}
				data-surface={surface["data-surface"]}
				className={`senly-showcase-stage ${surface.className} ${
					flush
						? "w-full"
						: `flex min-h-[200px] w-full flex-wrap items-center gap-4 p-7 sm:p-10 ${
								align === "center" ? "justify-center" : "justify-start"
							}`
				}`}
			>
				<AnimatePresence mode="wait" initial={false}>
					<motion.div
						key={resetKey}
						initial={{ opacity: 0, scale: 0.97, filter: "blur(3px)" }}
						animate={{ opacity: 1, scale: 1, filter: "blur(0px)" }}
						exit={{ opacity: 0, scale: 0.97, filter: "blur(3px)" }}
						transition={{ duration: 0.22, ease: EASE_OUT }}
						className={
							flush
								? "w-full"
								: `flex w-full flex-wrap items-center gap-4 ${
										align === "center" ? "justify-center" : "justify-start"
									}`
						}
					>
						<Demo />
					</motion.div>
				</AnimatePresence>
			</div>

			<div className="flex items-center gap-3 px-3 pt-3 pb-1.5">
				<div className="min-w-0 shrink">
					<p className="truncate text-[13px] leading-[18px] font-medium tracking-[-0.01em] text-fd-foreground">
						{title ?? "Interactive preview"}
					</p>
					{description ? (
						<p className="senly-showcase-subtitle mt-0.5 text-fd-muted-foreground">
							{description}
						</p>
					) : null}
				</div>
				<span
					className="senly-showcase-leader hidden sm:block"
					aria-hidden="true"
				/>
				<div className="ml-auto flex shrink-0 items-center gap-1.5 sm:ml-0">
					<SurfaceThemePills theme={surfaceTheme} onChange={setSurfaceTheme} />
					<ResetPillButton onReset={() => setResetKey((k) => k + 1)} />
				</div>
			</div>
		</article>
	);
}

export interface PreviewGridProps {
	columns?: 2 | 3;
	children: ReactNode;
}

export function PreviewGrid({ columns = 2, children }: PreviewGridProps) {
	return (
		<div
			className={`not-prose my-7 grid gap-4 ${
				columns === 3
					? "grid-cols-1 md:grid-cols-3"
					: "grid-cols-1 sm:grid-cols-2"
			}`}
		>
			{children}
		</div>
	);
}

export interface PreviewTileProps {
	name: string;
	label: string;
	hint?: string;
}

export function PreviewTile({ name, label, hint }: PreviewTileProps) {
	const [resetKey, setResetKey] = useState(0);
	const Demo = PREVIEW_LOOKUP.get(name);

	if (!Demo) {
		return null;
	}

	return (
		<article className="senly-showcase-shell flex flex-col">
			<div className="senly-showcase-stage flex min-h-[168px] flex-1 items-center justify-center p-6">
				<AnimatePresence mode="wait" initial={false}>
					<motion.div
						key={resetKey}
						initial={{ opacity: 0, scale: 0.96, filter: "blur(3px)" }}
						animate={{ opacity: 1, scale: 1, filter: "blur(0px)" }}
						exit={{ opacity: 0, scale: 0.96, filter: "blur(3px)" }}
						transition={{ duration: 0.22, ease: EASE_OUT }}
						className="flex w-full items-center justify-center"
					>
						<Demo />
					</motion.div>
				</AnimatePresence>
			</div>
			<div className="flex items-center gap-2.5 px-3 pt-3 pb-1.5">
				<div className="min-w-0 shrink">
					<p className="truncate text-[13px] leading-[18px] font-medium tracking-[-0.01em] text-fd-foreground">
						{label}
					</p>
					{hint ? (
						<p className="senly-showcase-subtitle mt-0.5 text-fd-muted-foreground">
							{hint}
						</p>
					) : null}
				</div>
				<span className="senly-showcase-leader" aria-hidden="true" />
				<ResetPillButton
					onReset={() => setResetKey((k) => k + 1)}
					label={`Reset ${label}`}
				/>
			</div>
		</article>
	);
}

export interface ComponentPlaygroundProps {
	name: string;
	title?: string;
}

export function ComponentPlayground({ name, title }: ComponentPlaygroundProps) {
	const playgroundId = useId();
	const spec = PLAYGROUND_LOOKUP.get(name);
	const [values, setValues] = useState<Record<string, string | boolean>>(() => {
		if (!spec) return {};
		const init: Record<string, string | boolean> = {};
		for (const ctrl of spec.controls) {
			init[ctrl.key] = ctrl.defaultValue;
		}
		return init;
	});
	const [surfaceTheme, setSurfaceTheme] = useState<SurfaceTheme>("inherit");
	const [copied, setCopied] = useState(false);

	if (!spec) {
		return null;
	}

	const snippet = spec.code(values);
	const surface = surfaceAttributes(surfaceTheme);

	async function handleCopy() {
		try {
			await navigator.clipboard.writeText(snippet);
			setCopied(true);
			setTimeout(() => setCopied(false), 1500);
		} catch {
			// Ignore clipboard failures in restricted contexts.
		}
	}

	function handleReset() {
		if (!spec) return;
		const next: Record<string, string | boolean> = {};
		for (const ctrl of spec.controls) {
			next[ctrl.key] = ctrl.defaultValue;
		}
		setValues(next);
	}

	return (
		<article className="senly-showcase-shell not-prose my-7">
			<div className="grid grid-cols-1 gap-2.5 md:grid-cols-[minmax(0,1fr)_252px]">
				<div
					data-senly-theme={surface["data-senly-theme"]}
					data-theme={surface["data-theme"]}
					data-surface={surface["data-surface"]}
					className={`senly-showcase-stage ${surface.className} flex min-h-[240px] items-center justify-center p-8`}
				>
					<motion.div
						layout
						transition={SPRING}
						className="flex w-full items-center justify-center"
					>
						{spec.render(values)}
					</motion.div>
				</div>

				<div className="senly-showcase-inspector flex flex-col justify-between gap-4 p-4">
					<div className="flex flex-col gap-4">
						{spec.controls.map((ctrl) => {
							const current = values[ctrl.key];
							if (ctrl.type === "boolean") {
								const active = Boolean(current);
								return (
									<label
										key={ctrl.key}
										className="flex cursor-pointer items-center justify-between gap-2 text-xs"
									>
										<span className="font-mono text-[11.5px] font-medium text-fd-foreground">
											{ctrl.label}
										</span>
										<button
											type="button"
											role="switch"
											aria-checked={active}
											onClick={() =>
												setValues((prev) => ({
													...prev,
													[ctrl.key]: !active,
												}))
											}
											className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border-0 p-0.5 transition-colors duration-200 ${
												active
													? "bg-brand-deep"
													: "bg-black/10 dark:bg-white/14"
											}`}
										>
											<motion.span
												layout
												transition={SPRING}
												className={`inline-block size-4 rounded-full bg-white shadow-xs ${
													active ? "ml-auto" : "mr-auto"
												}`}
											/>
										</button>
									</label>
								);
							}

							return (
								<div key={ctrl.key} className="space-y-1.5">
									<p className="font-mono text-[11px] font-medium text-fd-muted-foreground">
										{ctrl.label}
									</p>
									<div className="senly-showcase-chip-group">
										{ctrl.options.map((opt) => {
											const selected = current === opt;
											return (
												<button
													key={opt}
													type="button"
													aria-pressed={selected}
													onClick={() =>
														setValues((prev) => ({
															...prev,
															[ctrl.key]: opt,
														}))
													}
													className={`relative z-0 rounded-lg border-0 px-2.5 py-1 font-mono text-[11px] font-medium transition-colors duration-200 active:scale-95 ${
														selected
															? "text-fd-foreground"
															: "text-fd-muted-foreground hover:text-fd-foreground"
													}`}
												>
													{selected ? (
														<motion.span
															layoutId={`chip-${playgroundId}-${ctrl.key}`}
															transition={SPRING}
															className="absolute inset-0 -z-10 rounded-lg bg-white shadow-[0_1px_2px_rgb(0_0_0/7%),inset_0_0_0_1px_rgb(0_0_0/6%)] dark:bg-white/12 dark:shadow-[0_1px_2px_rgb(0_0_0/28%),inset_0_0_0_1px_rgb(255_255_255/10%)]"
														/>
													) : null}
													{opt}
												</button>
											);
										})}
									</div>
								</div>
							);
						})}
					</div>

					<div className="flex items-center justify-between gap-2 border-t border-dashed border-fd-border pt-3">
						<span className="text-[11px] font-medium text-fd-muted-foreground">
							Surface
						</span>
						<div className="flex items-center gap-1.5">
							<SurfaceThemePills
								theme={surfaceTheme}
								onChange={setSurfaceTheme}
							/>
							<ResetPillButton
								onReset={handleReset}
								label="Reset playground props"
							/>
						</div>
					</div>
				</div>
			</div>

			<div className="flex items-center justify-between gap-3 px-2.5 pt-3 pb-1">
				<div className="flex min-w-0 items-center gap-2.5">
					<span className="hidden shrink-0 text-[13px] font-medium text-fd-foreground sm:inline">
						{title ?? spec.title}
					</span>
					<AnimatePresence mode="wait" initial={false}>
						<motion.code
							key={snippet}
							initial={{ opacity: 0, y: 2 }}
							animate={{ opacity: 1, y: 0 }}
							exit={{ opacity: 0, y: -2 }}
							transition={{ duration: 0.16, ease: EASE_OUT }}
							className="truncate rounded-md bg-fd-muted/60 px-2 py-0.5 font-mono text-[11.5px] text-fd-foreground"
						>
							{snippet}
						</motion.code>
					</AnimatePresence>
				</div>
				<button
					type="button"
					onClick={handleCopy}
					title="Copy generated JSX"
					aria-label="Copy generated JSX"
					className="senly-showcase-pill-btn shrink-0"
				>
					<span className="senly-icon-morph">
						<span data-visible={String(!copied)}>
							<Copy className="size-3.5" aria-hidden="true" />
						</span>
						<span data-visible={String(copied)}>
							<Check className="size-3.5 text-emerald-500" aria-hidden="true" />
						</span>
					</span>
				</button>
			</div>
		</article>
	);
}
