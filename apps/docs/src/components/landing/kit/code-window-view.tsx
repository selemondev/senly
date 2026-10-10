"use client";

import {
	useId,
	useLayoutEffect,
	useRef,
	useState,
	type KeyboardEvent,
} from "react";

import { cn } from "./cn";
import { FrameDots } from "./frame";
import { useSwap } from "./use-swap";

export interface HighlightedFile {
	name: string;
	html: string;
}

interface Shown {
	contentKey: string | undefined;
	tab: number;
	files: HighlightedFile[];
}

/**
 * The frame, tab bar and size stay put when the file changes; only the code and, when `contentKey`
 * changes, the tab labels fade out and the next file rises in line by line.
 */
export function CodeWindowView({
	files,
	defaultFile,
	contentKey,
	steady = true,
	id,
	label,
	className,
}: {
	files: HighlightedFile[];
	defaultFile?: string;
	/** Names the current set of files; a new key opens the new set on its first file. */
	contentKey?: string;
	/** Sizes the code area to the tallest file so switching never changes the window's height. */
	steady?: boolean;
	id?: string;
	label: string;
	className?: string;
}) {
	const baseId = useId();
	const panelRef = useRef<HTMLDivElement>(null);
	const tabListRef = useRef<HTMLDivElement>(null);
	const sizersRef = useRef<HTMLDivElement>(null);
	const tabRefs = useRef<(HTMLButtonElement | null)[]>([]);
	const indicatorRef = useRef<HTMLSpanElement>(null);
	const [tab, setTab] = useState(() =>
		Math.max(
			0,
			files.findIndex((file) => file.name === defaultFile),
		),
	);
	const [openedKey, setOpenedKey] = useState(contentKey);
	const [labelsSwapped, setLabelsSwapped] = useState(false);

	if (openedKey !== contentKey) {
		setOpenedKey(contentKey);
		setTab(0);
	}

	const { shown, leaving, phase, reduced } = useSwap<Shown>(
		{ contentKey, tab, files },
		(a, b) => a.contentKey === b.contentKey && a.tab === b.tab,
		{
			mustHide: () =>
				(panelRef.current?.scrollTop ?? 0) > 0 ||
				(panelRef.current?.scrollLeft ?? 0) > 0,
			onSwap: () => {
				const panel = panelRef.current;
				if (panel) {
					panel.scrollTop = 0;
					panel.scrollLeft = 0;
				}
				setLabelsSwapped(shown.contentKey !== contentKey);
			},
		},
	);
	const leavingFile = leaving ? leaving.files[leaving.tab] : undefined;

	const tabbed = files.length > 1;
	const shownFile = shown.files[shown.tab] ?? shown.files[0];
	const keyChanging = shown.contentKey !== contentKey;
	const labelPhase =
		phase === "out" && keyChanging
			? "out"
			: phase === "in" && labelsSwapped
				? "in"
				: "idle";

	useLayoutEffect(() => {
		const list = tabListRef.current;
		const indicator = indicatorRef.current;
		if (!list || !indicator) return;
		const place = () => {
			const selected = tabRefs.current[tab];
			if (!selected) return;
			indicator.style.transform = `translateX(${selected.offsetLeft + 12}px)`;
			indicator.style.width = `${Math.max(0, selected.offsetWidth - 24)}px`;
			const start = selected.offsetLeft;
			const end = start + selected.offsetWidth;
			if (start < list.scrollLeft || end > list.scrollLeft + list.clientWidth)
				list.scrollTo({ left: start, behavior: reduced ? "auto" : "smooth" });
		};
		const fade = () => {
			const before = list.scrollLeft > 1;
			const after = list.scrollLeft + list.clientWidth < list.scrollWidth - 1;
			if (before || after)
				list.dataset.fade = before && after ? "both" : before ? "start" : "end";
			else delete list.dataset.fade;
		};
		const update = () => {
			place();
			fade();
		};
		update();
		const observer = new ResizeObserver(update);
		observer.observe(list);
		// Tabs widen when the mono font loads without resizing a strip that is already clipped.
		for (const button of tabRefs.current) if (button) observer.observe(button);
		list.addEventListener("scroll", fade, { passive: true });
		return () => {
			observer.disconnect();
			list.removeEventListener("scroll", fade);
		};
	}, [tab, shown, reduced]);

	// The sizers clip their width, so when any file is wider than the panel the sideways scrollbar stays
	// on for every file and switching files never changes the window's height.
	useLayoutEffect(() => {
		const panel = panelRef.current;
		const sizers = sizersRef.current;
		if (!panel || !sizers) return;
		const update = () => {
			const wide = [...sizers.children].some(
				(sizer) => sizer.scrollWidth > sizer.clientWidth,
			);
			panel.style.overflowX = wide ? "scroll" : "";
		};
		update();
		const observer = new ResizeObserver(update);
		observer.observe(panel);
		// Lines widen when the mono font loads.
		for (const sizer of sizers.children) observer.observe(sizer);
		return () => observer.disconnect();
	}, [files]);

	function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
		const last = files.length - 1;
		const next =
			event.key === "ArrowRight"
				? tab === last
					? 0
					: tab + 1
				: event.key === "ArrowLeft"
					? tab === 0
						? last
						: tab - 1
					: event.key === "Home"
						? 0
						: event.key === "End"
							? last
							: null;
		if (next === null) return;
		event.preventDefault();
		setTab(next);
		tabRefs.current[next]?.focus();
	}

	return (
		<div
			id={id}
			role="region"
			aria-label={label}
			className={cn(
				"code-window overflow-hidden rounded-2xl border border-white/10 bg-[#16161a] text-[#e1e4e8] shadow-[0_24px_64px_-32px_rgb(0_0_0/0.6)]",
				className,
			)}
		>
			<div className="flex min-h-11 items-center gap-3 border-b border-white/10 pl-4 text-white/60">
				{/* Phones give the dots' width to the tabs, so every file name shows. */}
				<span className={cn("flex", tabbed && "max-sm:hidden")}>
					<FrameDots />
				</span>
				{tabbed ? (
					<div
						ref={tabListRef}
						role="tablist"
						aria-label={label}
						onKeyDown={onKeyDown}
						data-phase={labelPhase}
						className="code-window__tabs scrollbar-none relative flex min-w-0 gap-2 overflow-x-auto"
					>
						{files.map((file, at) => {
							const selected = at === tab;
							return (
								<button
									// Slots, not files, so a new set of files reuses the same tab buttons.
									key={at}
									ref={(node) => {
										tabRefs.current[at] = node;
									}}
									id={`${baseId}-tab-${at}`}
									type="button"
									role="tab"
									aria-selected={selected}
									aria-controls={`${baseId}-panel`}
									tabIndex={selected ? 0 : -1}
									onClick={() => setTab(at)}
									className="inline-flex min-h-11 shrink-0 items-center px-3 font-mono text-xs text-white/55 transition-colors hover:text-white/85 aria-selected:text-white"
								>
									<span className="code-window__label">
										{shown.files[at]?.name ?? file.name}
									</span>
								</button>
							);
						})}
						<span
							ref={indicatorRef}
							aria-hidden="true"
							className="code-window__indicator absolute bottom-0 left-0 h-px bg-brand"
						/>
					</div>
				) : (
					<span className="truncate font-mono text-xs">{files[0]?.name}</span>
				)}
			</div>
			<div
				ref={panelRef}
				id={`${baseId}-panel`}
				role={tabbed ? "tabpanel" : undefined}
				aria-labelledby={tabbed ? `${baseId}-tab-${tab}` : undefined}
				aria-label={tabbed ? undefined : files[0]?.name}
				tabIndex={0}
				className="code-window__panel scrollbar-subtle max-h-[min(70vh,34rem)] overflow-auto outline-none focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-inset"
			>
				<div className="grid">
					{leavingFile ? (
						<div
							aria-hidden="true"
							inert
							className="code-leaving [grid-area:1/1] min-w-0"
							dangerouslySetInnerHTML={{ __html: leavingFile.html }}
						/>
					) : null}
					<div
						data-phase={phase}
						className="code-window__code [grid-area:1/1] min-w-0"
						dangerouslySetInnerHTML={{ __html: shownFile?.html ?? "" }}
					/>
					{/* Invisible copies of every file share the cell, so it keeps the tallest file's height. The cell
					    clips their width so only the visible file decides how far the panel scrolls sideways. */}
					{steady ? (
						<div
							ref={sizersRef}
							aria-hidden="true"
							inert
							className="invisible [grid-area:1/1] grid min-w-0 overflow-clip"
						>
							{files.map((file) => (
								<div
									key={file.name}
									className="[grid-area:1/1] min-w-0"
									dangerouslySetInnerHTML={{ __html: file.html }}
								/>
							))}
						</div>
					) : null}
				</div>
			</div>
		</div>
	);
}
