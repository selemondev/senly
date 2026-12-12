"use client";

import {
	useId,
	useLayoutEffect,
	useRef,
	useState,
	type KeyboardEvent,
	type ReactNode,
} from "react";

import { cn } from "./cn";
import { FrameDots } from "./frame";
import { nextTabIndex } from "./tabs";
import { useSwap } from "./use-swap";

export interface HighlightedFile {
	name: string;
	html?: string;
	node?: ReactNode;
}

interface Shown {
	contentKey: string | undefined;
	tab: number;
	files: HighlightedFile[];
}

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
	contentKey?: string;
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
	const keyChanging = shown.contentKey !== contentKey;
	// A framework's labels arrive before its highlighted source. Only freeze
	// the old files while the previous framework is fading out.
	const shownFiles = keyChanging ? shown.files : files;
	const shownFile = shownFiles[shown.tab] ?? shownFiles[0];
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
		const fade = () => {
			const before = list.scrollLeft > 1;
			const after = list.scrollLeft + list.clientWidth < list.scrollWidth - 1;
			if (before || after)
				list.dataset.fade = before && after ? "both" : before ? "start" : "end";
			else delete list.dataset.fade;
		};
		const update = () => {
			const selected = tabRefs.current[tab];
			const scrollLeft = list.scrollLeft;
			const clientWidth = list.clientWidth;
			const scrollWidth = list.scrollWidth;
			const start = selected?.offsetLeft ?? 0;
			const width = selected?.offsetWidth ?? 0;
			const before = scrollLeft > 1;
			const after = scrollLeft + clientWidth < scrollWidth - 1;

			if (selected) {
				indicator.style.transform = `translateX(${start + 12}px)`;
				indicator.style.width = `${Math.max(0, width - 24)}px`;
				if (start < scrollLeft || start + width > scrollLeft + clientWidth)
					list.scrollTo({ left: start, behavior: reduced ? "auto" : "smooth" });
			}
			if (before || after)
				list.dataset.fade = before && after ? "both" : before ? "start" : "end";
			else delete list.dataset.fade;
		};
		const frame = requestAnimationFrame(update);
		const observer = new ResizeObserver(update);
		observer.observe(list);
		for (const button of tabRefs.current) if (button) observer.observe(button);
		list.addEventListener("scroll", fade, { passive: true });
		return () => {
			cancelAnimationFrame(frame);
			observer.disconnect();
			list.removeEventListener("scroll", fade);
		};
	}, [tab, shown, reduced]);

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
		const frame = requestAnimationFrame(update);
		const observer = new ResizeObserver(update);
		observer.observe(panel);
		for (const sizer of sizers.children) observer.observe(sizer);
		return () => {
			cancelAnimationFrame(frame);
			observer.disconnect();
		};
	}, [files]);

	useLayoutEffect(() => {
		const panel = panelRef.current;
		if (!panel) return;
		const fade = () => {
			const more = panel.scrollLeft + panel.clientWidth < panel.scrollWidth - 1;
			if (more) panel.dataset.fade = "end";
			else delete panel.dataset.fade;
		};
		const frame = requestAnimationFrame(fade);
		const observer = new ResizeObserver(fade);
		observer.observe(panel);
		if (panel.firstElementChild) observer.observe(panel.firstElementChild);
		panel.addEventListener("scroll", fade, { passive: true });
		return () => {
			cancelAnimationFrame(frame);
			observer.disconnect();
			panel.removeEventListener("scroll", fade);
		};
	}, [shown]);

	function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
		const next = nextTabIndex(event.key, tab, files.length);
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
				"code-window min-w-0 max-w-full overflow-hidden rounded-2xl border border-white/10 bg-[#16161a] text-[#e1e4e8] shadow-[0_24px_64px_-32px_rgb(0_0_0/0.6)]",
				className,
			)}
		>
			<div className="flex min-h-11 items-center gap-3 border-b border-white/10 pl-4 text-white/60">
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
										{shownFiles[at]?.name ?? file.name}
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
				className="code-window__panel scrollbar-subtle max-h-[min(70vh,34rem)] overflow-auto outline-none focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-inset max-sm:data-[fade=end]:[mask-image:linear-gradient(to_right,#000_calc(100%-2rem),transparent)]"
			>
				<div className="grid grid-cols-[minmax(0,1fr)]">
					{leavingFile ? (
						<div
							aria-hidden="true"
							inert
							className="code-leaving [grid-area:1/1] min-w-0"
							{...(leavingFile.node !== undefined
								? { children: leavingFile.node }
								: {
										dangerouslySetInnerHTML: { __html: leavingFile.html ?? "" },
									})}
						/>
					) : null}
					<div
						data-phase={phase}
						className="code-window__code [grid-area:1/1] min-w-0"
						{...(shownFile?.node === undefined && shownFile?.html === undefined
							? {
									children: (
										<p role="status" className="p-4 text-sm opacity-70">
											Loading code…
										</p>
									),
								}
							: shownFile?.node !== undefined
								? { children: shownFile.node }
								: {
										dangerouslySetInnerHTML: { __html: shownFile?.html ?? "" },
									})}
					/>
					{steady ? (
						<div
							ref={sizersRef}
							aria-hidden="true"
							inert
							className="invisible [grid-area:1/1] grid grid-cols-[minmax(0,1fr)] min-w-0 overflow-clip"
						>
							{files.map((file) => (
								<div
									key={file.name}
									className="[grid-area:1/1] min-w-0"
									{...(file.node !== undefined
										? { children: file.node }
										: { dangerouslySetInnerHTML: { __html: file.html ?? "" } })}
								/>
							))}
						</div>
					) : null}
				</div>
			</div>
		</div>
	);
}
