"use client";

import {
	useEffect,
	useId,
	useLayoutEffect,
	useRef,
	useState,
	type KeyboardEvent,
} from "react";

import {
	cn,
	PACKAGE_MANAGERS,
	PackageManagerLogo,
	usePackageManager,
} from "@/components/landing/kit/client";
import type { CommandToken } from "@/components/landing/kit/highlight";
import type { PackageManager } from "@/components/landing/kit/install-command";
import { useSwap } from "@/components/landing/kit/use-swap";

type CopyState = "idle" | "copied" | "failed";

export interface InstallCommand {
	text: string;
	tokens: readonly CommandToken[];
}

/** `card` sits on the page; `band` is a centred glass prompt on the closing band. */
export type InstallSurface = "card" | "band";

const SURFACES: Record<
	InstallSurface,
	{
		root: string;
		tablist: string;
		tab: string;
		selected: string;
		idle: string;
		panel: string;
		prompt: string;
		code: string;
		line: string;
		copy: string;
		copied: string;
		failed: string;
		focus: string;
		indicator: string;
	}
> = {
	card: {
		root: "max-w-md overflow-hidden rounded-xl border border-fd-border bg-fd-card shadow-[inset_0_1px_0_rgb(255_255_255/0.04)]",
		tablist: "gap-2 border-b border-fd-border px-1.5",
		tab: "text-xs",
		selected: "text-fd-foreground",
		idle: "text-fd-muted-foreground hover:text-fd-foreground",
		panel: "gap-2 py-0.5 pr-0.5 pl-4 text-sm",
		prompt: "text-fd-muted-foreground",
		code: "flex-1 text-fd-foreground",
		line: "truncate",
		copy: "text-fd-muted-foreground hover:bg-fd-accent hover:text-fd-foreground",
		copied: "text-brand-text",
		failed: "text-[var(--senly-color-destructive-subtle-foreground)]",
		focus: "focus-visible:outline-brand",
		indicator: "bg-brand",
	},
	band: {
		// Glass over the band, so it follows the band's theme (dark band on the light page).
		// Left-aligned so a short command sits right after the prompt inside a centred section.
		root: "max-w-xl overflow-hidden rounded-xl border border-black/10 bg-black/[0.03] text-left backdrop-blur-sm [color-scheme:light] dark:border-white/10 dark:bg-white/[0.04] dark:[color-scheme:dark]",
		tablist:
			"justify-center gap-1 border-b border-black/10 px-1.5 dark:border-white/10",
		tab: "text-xs sm:text-sm",
		selected: "text-fd-foreground",
		idle: "text-black/60 hover:text-black dark:text-white/60 dark:hover:text-white",
		// One centred block as wide as the longest command, so the prompt and copy button hold still.
		panel:
			"mx-auto w-fit max-w-full gap-2 py-1 pr-1 pl-4 text-sm sm:gap-3 sm:text-base",
		prompt: "text-black/50 dark:text-white/50",
		// A long command scrolls inside its own line instead of widening the page.
		code: "overflow-x-auto py-1 text-fd-foreground",
		line: "whitespace-pre",
		copy: "text-black/60 hover:bg-black/[0.06] hover:text-black dark:text-white/60 dark:hover:bg-white/10 dark:hover:text-white",
		copied: "text-brand-text",
		failed: "text-[var(--senly-color-destructive-subtle-foreground)]",
		focus: "focus-visible:outline-brand",
		indicator: "bg-brand",
	},
};

function Command({ command }: { command: InstallCommand }) {
	// light-dark() follows the surface's color-scheme, so each surface gets its theme's colours.
	return command.tokens.map((token, at) => (
		<span
			key={at}
			style={{ color: `light-dark(${token.light}, ${token.dark})` }}
		>
			{token.content}
		</span>
	));
}

export function InstallTabsView({
	className,
	commands,
	surface = "card",
}: {
	className?: string;
	commands: Record<PackageManager, InstallCommand>;
	surface?: InstallSurface;
}) {
	const styles = SURFACES[surface];
	const baseId = useId();
	const [manager, setManager] = usePackageManager();
	const current = PACKAGE_MANAGERS.indexOf(manager);
	const command = commands[manager].text;
	const tabRefs = useRef<(HTMLButtonElement | null)[]>([]);
	const indicatorRef = useRef<HTMLSpanElement>(null);
	const { shown, leaving, phase } = useSwap(manager, (a, b) => a === b);
	const [copy, setCopy] = useState<CopyState>("idle");
	const timer = useRef<ReturnType<typeof setTimeout>>(undefined);

	useEffect(() => () => clearTimeout(timer.current), []);

	// One indicator slides to the selected tab, matching the tab's inset-x-2 underline.
	useLayoutEffect(() => {
		const tab = tabRefs.current[current];
		const indicator = indicatorRef.current;
		if (!tab || !indicator) return;
		const place = () => {
			indicator.style.transform = `translateX(${tab.offsetLeft + 8}px)`;
			indicator.style.width = `${Math.max(0, tab.offsetWidth - 16)}px`;
		};
		place();
		const observer = new ResizeObserver(place);
		observer.observe(tab);
		return () => observer.disconnect();
	}, [current]);

	function select(index: number) {
		const item = PACKAGE_MANAGERS[index];
		if (!item) return;
		setManager(item);
		tabRefs.current[index]?.focus();
	}

	function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
		const last = PACKAGE_MANAGERS.length - 1;
		const next =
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
		if (next === null) return;
		event.preventDefault();
		select(next);
	}

	async function copyCommand() {
		clearTimeout(timer.current);
		let next: CopyState = "copied";
		try {
			await navigator.clipboard.writeText(command);
		} catch {
			next = "failed";
		}
		setCopy(next);
		timer.current = setTimeout(() => setCopy("idle"), 2000);
	}

	return (
		<div className={cn("w-full", styles.root, className)}>
			<div
				role="tablist"
				aria-label="Package manager"
				onKeyDown={onKeyDown}
				className={cn("relative flex items-stretch", styles.tablist)}
			>
				{PACKAGE_MANAGERS.map((item, index) => {
					const selected = index === current;
					return (
						<button
							key={item}
							ref={(node) => {
								tabRefs.current[index] = node;
							}}
							id={`${baseId}-tab-${item}`}
							type="button"
							role="tab"
							aria-selected={selected}
							aria-controls={`${baseId}-panel`}
							tabIndex={selected ? 0 : -1}
							onClick={() => setManager(item)}
							className={cn(
								"relative inline-flex min-h-11 min-w-11 items-center justify-center gap-1.5 px-2.5 font-mono transition-colors focus-visible:outline-2 focus-visible:-outline-offset-4",
								styles.focus,
								styles.tab,
								selected ? styles.selected : styles.idle,
							)}
						>
							<PackageManagerLogo manager={item} />
							{item}
						</button>
					);
				})}
				<span
					ref={indicatorRef}
					aria-hidden="true"
					className={cn(
						"code-window__indicator absolute -bottom-px left-0 h-px",
						styles.indicator,
					)}
				/>
			</div>
			<div
				id={`${baseId}-panel`}
				role="tabpanel"
				aria-labelledby={`${baseId}-tab-${manager}`}
				className={cn("flex items-center font-mono", styles.panel)}
			>
				<span aria-hidden="true" className={cn("select-none", styles.prompt)}>
					$
				</span>
				<code className={cn("grid min-w-0", styles.code)}>
					{surface === "band"
						? PACKAGE_MANAGERS.map((item) => (
								<span
									key={item}
									aria-hidden="true"
									className={cn("invisible [grid-area:1/1]", styles.line)}
								>
									<Command command={commands[item]} />
								</span>
							))
						: null}
					{leaving ? (
						<span
							aria-hidden="true"
							className={cn("code-leaving [grid-area:1/1]", styles.line)}
						>
							<Command command={commands[leaving]} />
						</span>
					) : null}
					<span
						data-phase={phase}
						className={cn("code-swap [grid-area:1/1]", styles.line)}
					>
						<Command command={commands[shown]} />
					</span>
				</code>
				<button
					type="button"
					onClick={copyCommand}
					aria-label={`Copy command: ${command}`}
					className={cn(
						"inline-flex size-11 shrink-0 items-center justify-center rounded-lg transition-colors focus-visible:outline-2 focus-visible:-outline-offset-4",
						styles.focus,
						styles.copy,
					)}
				>
					{copy === "copied" ? (
						<svg
							aria-hidden="true"
							viewBox="0 0 16 16"
							className={cn("size-4", styles.copied)}
							fill="none"
							stroke="currentColor"
							strokeWidth="1.5"
							strokeLinecap="round"
							strokeLinejoin="round"
						>
							<path d="M3 8.5l3 3 7-7" />
						</svg>
					) : copy === "failed" ? (
						<svg
							aria-hidden="true"
							viewBox="0 0 16 16"
							className={cn("size-4", styles.failed)}
							fill="none"
							stroke="currentColor"
							strokeWidth="1.5"
							strokeLinecap="round"
						>
							<path d="M4 4l8 8M12 4l-8 8" />
						</svg>
					) : (
						<svg
							aria-hidden="true"
							viewBox="0 0 16 16"
							className="size-4"
							fill="none"
							stroke="currentColor"
							strokeWidth="1.5"
							strokeLinejoin="round"
						>
							<rect x="5" y="5" width="8.5" height="8.5" rx="1.5" />
							<path d="M3 10.5V3.5A1 1 0 0 1 4 2.5h6.5" strokeLinecap="round" />
						</svg>
					)}
				</button>
			</div>
			<span role="status" aria-live="polite" className="sr-only">
				{copy === "copied" ? "Copied" : copy === "failed" ? "Copy failed" : ""}
			</span>
		</div>
	);
}
