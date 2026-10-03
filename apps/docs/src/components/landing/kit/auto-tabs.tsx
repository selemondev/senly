"use client";

import { AnimatePresence, motion, useIsPresent } from "motion/react";
import {
	useEffect,
	useId,
	useRef,
	useState,
	type KeyboardEvent,
	type ReactNode,
} from "react";

import { cn } from "./cn";
import { usePlayback } from "./use-playback";

export interface AutoTabsProps<T extends string> {
	tabs: { id: T; label: string }[];
	durationMs?: number;
	render: (id: T) => ReactNode;
	label: string;
}

const ROW_INSET = 4;

export function AutoTabs<T extends string>({
	tabs,
	durationMs = 6000,
	render,
	label,
}: AutoTabsProps<T>) {
	const baseId = useId();
	const rootRef = useRef<HTMLDivElement>(null);
	const barRef = useRef<HTMLSpanElement>(null);
	const tabRefs = useRef<(HTMLButtonElement | null)[]>([]);
	const rowRef = useRef<HTMLDivElement>(null);
	const elapsed = useRef(0);
	const [index, setIndex] = useState(0);
	const [stopped, setStopped] = useState(false);
	const { active, reduced } = usePlayback(rootRef);
	const autoplay = !stopped && !reduced && tabs.length > 1;
	const playing = autoplay && active;
	const current = tabs[index] ?? tabs[0];

	useEffect(() => {
		elapsed.current = 0;
		if (barRef.current) barRef.current.style.transform = "scaleX(0)";
		const row = rowRef.current;
		const tab = tabRefs.current[index];
		if (!row || !tab) return;
		// Scroll only the tab row; element.scrollIntoView would also move the page vertically.
		const rowBox = row.getBoundingClientRect();
		const tabBox = tab.getBoundingClientRect();
		const overflowLeft = tabBox.left - rowBox.left - ROW_INSET;
		const overflowRight = tabBox.right - rowBox.right + ROW_INSET;
		const shift =
			overflowLeft < 0 ? overflowLeft : overflowRight > 0 ? overflowRight : 0;
		if (shift !== 0) {
			row.scrollTo({
				left: row.scrollLeft + shift,
				behavior: reduced ? "auto" : "smooth",
			});
		}
	}, [index, reduced]);

	useEffect(() => {
		if (!playing) return;
		let frame = 0;
		let last: number | undefined;
		const tick = (now: number) => {
			elapsed.current += last === undefined ? 0 : Math.max(0, now - last);
			last = now;
			const progress = Math.min(Math.max(elapsed.current / durationMs, 0), 1);
			if (barRef.current)
				barRef.current.style.transform = `scaleX(${progress})`;
			if (progress >= 1) {
				elapsed.current = 0;
				setIndex((value) => (value + 1) % tabs.length);
			}
			frame = requestAnimationFrame(tick);
		};
		frame = requestAnimationFrame(tick);
		return () => cancelAnimationFrame(frame);
	}, [playing, durationMs, tabs.length]);

	function select(next: number, focus: boolean) {
		setStopped(true);
		setIndex(next);
		if (focus) tabRefs.current[next]?.focus();
	}

	function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
		const last = tabs.length - 1;
		const next =
			event.key === "ArrowRight" || event.key === "ArrowDown"
				? index === last
					? 0
					: index + 1
				: event.key === "ArrowLeft" || event.key === "ArrowUp"
					? index === 0
						? last
						: index - 1
					: event.key === "Home"
						? 0
						: event.key === "End"
							? last
							: null;
		if (next === null) return;
		event.preventDefault();
		select(next, true);
	}

	if (!current) return null;

	return (
		<div ref={rootRef} className="flex flex-col gap-4">
			<div
				ref={rowRef}
				role="tablist"
				aria-label={label}
				onKeyDown={onKeyDown}
				className="-mx-1 flex gap-3 overflow-x-auto px-1 py-1"
			>
				{tabs.map((tab, tabIndex) => {
					const selected = tabIndex === index;
					return (
						<button
							key={tab.id}
							ref={(node) => {
								tabRefs.current[tabIndex] = node;
							}}
							id={`${baseId}-tab-${tab.id}`}
							type="button"
							role="tab"
							aria-selected={selected}
							aria-controls={`${baseId}-panel`}
							tabIndex={selected ? 0 : -1}
							onClick={() => select(tabIndex, false)}
							className={cn(
								"relative inline-flex min-h-11 shrink-0 items-center overflow-hidden rounded-lg border px-4 text-sm font-medium transition-colors",
								selected
									? "border-fd-border bg-fd-secondary text-fd-foreground"
									: "border-transparent text-fd-muted-foreground hover:text-fd-foreground",
							)}
						>
							{tab.label}
							{selected ? (
								<span
									aria-hidden="true"
									className="absolute inset-x-0 bottom-0 h-0.5 bg-fd-border"
								>
									<span
										ref={autoplay ? barRef : undefined}
										data-autotabs-progress={autoplay ? "" : undefined}
										className={cn(
											"absolute inset-0 origin-left",
											autoplay ? "bg-brand" : "bg-fd-foreground",
										)}
										style={autoplay ? { transform: "scaleX(0)" } : undefined}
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
				aria-labelledby={`${baseId}-tab-${current.id}`}
				tabIndex={0}
				className="grid min-w-0 rounded-2xl outline-none focus-visible:ring-2 focus-visible:ring-brand"
			>
				<AnimatePresence initial={false}>
					<PanelLayer key={current.id} reduced={reduced}>
						{render(current.id)}
					</PanelLayer>
				</AnimatePresence>
			</div>
		</div>
	);
}

/** Stacks panels in one grid cell: the incoming one fades in on top before the outgoing one leaves. */
function PanelLayer({
	reduced,
	children,
}: {
	reduced: boolean;
	children: ReactNode;
}) {
	const present = useIsPresent();
	return (
		<motion.div
			aria-hidden={present ? undefined : true}
			inert={!present}
			initial={reduced ? false : { opacity: 0 }}
			animate={{ opacity: 1 }}
			exit={
				reduced
					? { opacity: 0, transition: { duration: 0 } }
					: { opacity: 0, transition: { delay: 0.24, duration: 0.12 } }
			}
			transition={{ duration: reduced ? 0 : 0.24, ease: [0.33, 1, 0.68, 1] }}
			className={cn(
				"col-start-1 row-start-1 min-w-0",
				present ? "z-10" : "pointer-events-none z-0",
			)}
		>
			{children}
		</motion.div>
	);
}
