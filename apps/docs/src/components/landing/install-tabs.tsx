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
	installCommand,
	PACKAGE_MANAGERS,
	PackageManagerLogo,
	usePackageManager,
} from "@/components/landing/kit/client";
import {
	useCommandTokens,
	type ThemedToken,
} from "@/components/landing/kit/use-command-tokens";
import { useSwap } from "@/components/landing/kit/use-swap";

type CopyState = "idle" | "copied" | "failed";

/** The command in the code theme's colours, or plain until the highlighter loads. */
function Command({
	command,
	highlight,
}: {
	command: string;
	highlight: ((command: string) => ThemedToken[]) | undefined;
}) {
	if (!highlight) return command;
	// light-dark() follows the surface's color-scheme, so inverse bands get the matching theme.
	return highlight(command).map((token, at) => (
		<span
			key={at}
			style={{ color: `light-dark(${token.light}, ${token.dark})` }}
		>
			{token.content}
		</span>
	));
}

export function InstallTabs({ className }: { className?: string }) {
	const baseId = useId();
	const [manager, setManager] = usePackageManager();
	const current = PACKAGE_MANAGERS.indexOf(manager);
	const command = installCommand(manager, "@senly/core");
	const tabRefs = useRef<(HTMLButtonElement | null)[]>([]);
	const indicatorRef = useRef<HTMLSpanElement>(null);
	const { shown, leaving, phase } = useSwap(command, (a, b) => a === b);
	const highlight = useCommandTokens();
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
		<div
			className={cn(
				"w-full max-w-md overflow-hidden rounded-xl border border-fd-border bg-fd-card shadow-[inset_0_1px_0_rgb(255_255_255/0.04)]",
				className,
			)}
		>
			<div
				role="tablist"
				aria-label="Package manager"
				onKeyDown={onKeyDown}
				className="relative flex items-stretch gap-2 border-b border-fd-border px-1.5"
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
								"relative inline-flex min-h-11 min-w-11 items-center justify-center gap-1.5 px-2.5 font-mono text-xs transition-colors focus-visible:outline-2 focus-visible:-outline-offset-4 focus-visible:outline-brand",
								selected
									? "text-fd-foreground"
									: "text-fd-muted-foreground hover:text-fd-foreground",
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
					className="code-window__indicator absolute -bottom-px left-0 h-px bg-brand"
				/>
			</div>
			<div
				id={`${baseId}-panel`}
				role="tabpanel"
				aria-labelledby={`${baseId}-tab-${manager}`}
				className="flex items-center gap-2 py-0.5 pr-0.5 pl-4 font-mono text-sm"
			>
				<span
					aria-hidden="true"
					className="select-none text-fd-muted-foreground"
				>
					$
				</span>
				<code className="grid min-w-0 flex-1 text-fd-foreground">
					{leaving ? (
						<span
							aria-hidden="true"
							className="code-leaving [grid-area:1/1] truncate"
						>
							<Command command={leaving} highlight={highlight} />
						</span>
					) : null}
					<span
						data-phase={phase}
						className="code-swap [grid-area:1/1] truncate"
					>
						<Command command={shown} highlight={highlight} />
					</span>
				</code>
				<button
					type="button"
					onClick={copyCommand}
					aria-label={`Copy command: ${command}`}
					className="inline-flex size-11 shrink-0 items-center justify-center rounded-lg text-fd-muted-foreground transition-colors hover:bg-fd-accent hover:text-fd-foreground focus-visible:outline-2 focus-visible:-outline-offset-4 focus-visible:outline-brand"
				>
					{copy === "copied" ? (
						<svg
							aria-hidden="true"
							viewBox="0 0 16 16"
							className="size-4 text-brand-text"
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
							className="size-4 text-[var(--senly-color-destructive-subtle-foreground)]"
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
