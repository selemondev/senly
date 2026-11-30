"use client";

import { AnimatePresence, motion } from "motion/react";
import {
	useEffect,
	useId,
	useRef,
	useState,
	type FocusEvent,
	type KeyboardEvent,
} from "react";

import { cn } from "./cn";
import { STAGE_EASE, type ShowcaseView } from "./showcase";
import { nextTabIndex } from "./tabs";
import { usePlayback } from "./use-playback";

function slot(open: boolean) {
	return open
		? { x: "-50%", y: 0, scale: 1, opacity: 1, filter: "blur(0px)" }
		: { x: "-50%", y: 12, scale: 0.98, opacity: 0, filter: "blur(4px)" };
}

export type TabbedStageView = ShowcaseView & { items: readonly string[] };

export function TabbedStage({
	views,
	rowMs = 7000,
}: {
	views: readonly TabbedStageView[];
	rowMs?: number;
}) {
	const baseId = useId();
	const rootRef = useRef<HTMLDivElement>(null);
	const barRefs = useRef<(HTMLSpanElement | null)[]>([]);
	const tabRefs = useRef<(HTMLButtonElement | null)[]>([]);
	const tablistRef = useRef<HTMLDivElement>(null);
	const elapsed = useRef(0);
	const [index, setIndex] = useState(0);
	const [stopped, setStopped] = useState(false);
	const [hovered, setHovered] = useState(false);
	const [focused, setFocused] = useState(false);
	const { active, reduced } = usePlayback(rootRef);
	const autoplay = !stopped && !reduced;
	const playing = autoplay && active && !hovered && !focused;
	const demoPlaying = active && !reduced;
	const view = views[index] ?? views[0]!;
	const viewMs = view.ms ?? rowMs;
	const count = views.length;

	useEffect(() => {
		elapsed.current = 0;
		for (const bar of barRefs.current)
			if (bar) bar.style.transform = "scaleX(0)";
		const list = tablistRef.current;
		const tab = tabRefs.current[index];
		if (list && tab && list.scrollWidth > list.clientWidth)
			list.scrollTo({
				left: tab.offsetLeft - (list.clientWidth - tab.offsetWidth) / 2,
				behavior: "smooth",
			});
	}, [index]);

	useEffect(() => {
		if (!playing) return;
		let frame = 0;
		let last: number | undefined;
		const tick = (now: number) => {
			elapsed.current += last === undefined ? 0 : Math.max(0, now - last);
			last = now;
			const progress = Math.min(elapsed.current / viewMs, 1);
			const bar = barRefs.current[index];
			if (bar) bar.style.transform = `scaleX(${progress})`;
			if (progress >= 1) {
				elapsed.current = 0;
				setIndex((value) => (value + 1) % count);
			}
			frame = requestAnimationFrame(tick);
		};
		frame = requestAnimationFrame(tick);
		return () => cancelAnimationFrame(frame);
	}, [playing, viewMs, count, index]);

	function select(next: number) {
		setStopped(true);
		setIndex(next);
	}

	function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
		const next = nextTabIndex(event.key, index, count);
		if (next === null) return;
		event.preventDefault();
		select(next);
		tabRefs.current[next]?.focus();
	}

	function onBlur(event: FocusEvent<HTMLDivElement>) {
		if (!event.currentTarget.contains(event.relatedTarget)) setFocused(false);
	}

	return (
		<div
			ref={rootRef}
			onPointerEnter={() => setHovered(true)}
			onPointerLeave={() => setHovered(false)}
			onFocus={() => setFocused(true)}
			onBlur={onBlur}
			className="tabbed-stage overflow-hidden rounded-3xl border border-fd-border bg-fd-card/50 [overflow-anchor:none]"
		>
			<div
				role="tablist"
				aria-label="Billing screens"
				onKeyDown={onKeyDown}
				ref={tablistRef}
				onScroll={(event) => {
					const list = event.currentTarget;
					list.toggleAttribute(
						"data-end",
						list.scrollLeft + list.clientWidth >= list.scrollWidth - 2,
					);
				}}
				className="tabbed-stage__tabs flex gap-1 overflow-x-auto border-b border-fd-border p-1.5 [scrollbar-width:none] max-sm:not-data-end:[mask-image:linear-gradient(to_right,#000_calc(100%-2.5rem),transparent)]"
			>
				{views.map((item, itemIndex) => {
					const selected = itemIndex === index;
					return (
						<button
							key={item.id}
							ref={(node) => {
								tabRefs.current[itemIndex] = node;
							}}
							id={`${baseId}-tab-${item.id}`}
							type="button"
							role="tab"
							aria-selected={selected}
							aria-controls={`${baseId}-panel`}
							tabIndex={selected ? 0 : -1}
							onClick={() => select(itemIndex)}
							className={cn(
								"relative flex min-h-11 shrink-0 items-center justify-center gap-2 overflow-hidden rounded-xl px-4 text-sm font-medium whitespace-nowrap transition-[color,background-color,box-shadow] duration-200 motion-reduce:transition-none sm:flex-1",
								selected
									? "bg-fd-background text-fd-foreground shadow-[0_1px_2px_rgba(19,19,22,0.06),0_0_0_1px_rgba(19,19,22,0.06)]"
									: "text-fd-muted-foreground hover:text-fd-foreground",
							)}
						>
							<span
								aria-hidden="true"
								className={cn(
									"size-1.5 rounded-full transition-colors",
									selected ? "bg-brand" : "bg-fd-muted-foreground/40",
								)}
							/>
							{item.label}
							{selected && autoplay ? (
								<span
									aria-hidden="true"
									className="absolute inset-x-3 bottom-0 h-px overflow-hidden"
								>
									<span
										ref={(node) => {
											barRefs.current[itemIndex] = node;
										}}
										className="absolute inset-0 origin-left bg-brand"
										style={{ transform: "scaleX(0)" }}
									/>
								</span>
							) : null}
						</button>
					);
				})}
			</div>

			<div
				id={`${baseId}-panel`}
				role="tabpanel"
				aria-labelledby={`${baseId}-tab-${view.id}`}
				className="tabbed-stage__body relative h-[34rem] bg-[radial-gradient(circle,color-mix(in_srgb,var(--color-fd-foreground)_9%,transparent)_1px,transparent_1.5px)] [background-size:20px_20px] [mask-image:linear-gradient(to_bottom,#000_calc(100%-6rem),transparent)] sm:h-[40rem] lg:h-[44rem]"
			>
				{views.map((item, itemIndex) => {
					const open = itemIndex === index;
					return (
						<motion.div
							key={item.id}
							inert={!open}
							aria-hidden={open ? undefined : true}
							className={cn(
								"absolute inset-y-0 left-1/2 flex flex-col justify-center-safe py-8 sm:py-12 [&>*]:w-full",
								item.cardClassName,
								open ? "z-20" : "pointer-events-none z-10",
							)}
							initial={false}
							animate={slot(open)}
							transition={
								reduced
									? { duration: 0 }
									: {
											duration: 0.7,
											ease: STAGE_EASE,
											opacity: { duration: 0.45, ease: STAGE_EASE },
										}
							}
						>
							{item.render(open, demoPlaying)}
						</motion.div>
					);
				})}
			</div>

			<div className="relative z-30 flex min-h-20 flex-col items-center justify-center gap-3 border-t border-fd-border bg-fd-background/70 px-6 py-4 text-center sm:flex-row sm:justify-between sm:text-left">
				<AnimatePresence mode="wait" initial={false}>
					<motion.p
						key={view.id}
						initial={reduced ? false : { opacity: 0, y: 4 }}
						animate={{ opacity: 1, y: 0 }}
						exit={reduced ? undefined : { opacity: 0, y: -4 }}
						transition={{ duration: 0.25, ease: STAGE_EASE }}
						className="max-w-xl text-sm text-pretty text-fd-muted-foreground"
					>
						{view.description}
					</motion.p>
				</AnimatePresence>
				<ul className="flex flex-wrap justify-center gap-2">
					{view.items.map((entry) => (
						<li
							key={entry}
							className="rounded-full border border-fd-border bg-fd-card px-3 py-1 font-mono text-xs text-fd-foreground"
						>
							{entry}
						</li>
					))}
				</ul>
			</div>
		</div>
	);
}
