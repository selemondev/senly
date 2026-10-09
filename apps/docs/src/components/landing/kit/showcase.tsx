"use client";

import { motion } from "motion/react";
import {
	useEffect,
	useId,
	useRef,
	useState,
	type FocusEvent,
	type KeyboardEvent,
	type ReactNode,
} from "react";

import { cn } from "./cn";
import { usePlayback } from "./use-playback";

export const STAGE_EASE = [0.22, 1, 0.36, 1] as const;

/** A row in the list. */
export interface ShowcaseItem {
	id: string;
	label: string;
	description: string;
	items: readonly string[];
	/** Announces the stage as a single picture; omit when the view holds live, interactive UI. */
	alt?: string;
	/** How long autoplay stays on this view, so a scripted demo can finish its loop; defaults to `rowMs`. */
	ms?: number;
}

/** A row with its own card on the stage. */
export interface ShowcaseView extends ShowcaseItem {
	/** Extra classes for this view's card on the stage, e.g. a wider width. */
	cardClassName?: string;
	/** `playing` is true while the stage is on screen and motion is allowed; hover and focus do not pause it. */
	render: (open: boolean, playing: boolean) => ReactNode;
}

interface ShowcaseBaseProps {
	header: ReactNode;
	rowMs?: number;
	/** Size and edge fade of the stage beside the list. */
	stageClassName?: string;
	/** Column split between the list and the stage at lg. */
	columnsClassName?: string;
}

export type ShowcaseProps = ShowcaseBaseProps &
	(
		| {
				views: readonly ShowcaseView[];
				stage?: undefined;
				/** Classes for every card on the stage. */
				cardClassName?: string;
				/** Classes for the cards around the open one. */
				neighbourClassName?: string;
		  }
		| {
				views: readonly ShowcaseItem[];
				/**
				 * One screen for every row that swaps its own contents, in place of the stacked cards. `replay`
				 * counts picks of the already open row; the screen restarts its demo when it changes.
				 */
				stage: (index: number, playing: boolean, replay: number) => ReactNode;
				cardClassName?: undefined;
				neighbourClassName?: undefined;
		  }
	);

/** Stage position by distance from the open view: open, next, previous, then below and above. */
export function stageSlot(offset: number, count: number) {
	if (offset === 0) return { x: "0%", y: "0%", opacity: 1 };
	if (offset === 1) return { x: "104%", y: "14%", opacity: 0.5 };
	if (offset === count - 1) return { x: "-104%", y: "-14%", opacity: 0.5 };
	if (offset === 2) return { x: "0%", y: "106%", opacity: 0.4 };
	if (offset === 3) return { x: "0%", y: "-106%", opacity: 0.4 };
	return { x: "0%", y: "106%", opacity: 0 };
}

function PanelBody({ item, hidden }: { item: ShowcaseItem; hidden: boolean }) {
	return (
		<div
			aria-hidden={hidden || undefined}
			inert={hidden}
			className={cn("[grid-area:1/1]", hidden && "invisible")}
		>
			<p className="text-[13px] text-pretty text-fd-muted-foreground">
				{item.description}
			</p>
			<ul className="mt-3 font-mono text-xs">
				{item.items.map((entry, entryIndex) => (
					<li
						key={entry}
						className={cn(
							"py-1.5",
							entryIndex === 0 ? "text-brand-text" : "text-fd-foreground",
						)}
					>
						{entry}
					</li>
				))}
			</ul>
		</div>
	);
}

export function Showcase(props: ShowcaseProps) {
	const {
		header,
		views,
		rowMs = 6000,
		stageClassName,
		columnsClassName = "lg:grid-cols-[minmax(0,35fr)_minmax(0,65fr)]",
	} = props;
	const baseId = useId();
	const rootRef = useRef<HTMLDivElement>(null);
	const barRef = useRef<HTMLSpanElement>(null);
	const buttonRefs = useRef<(HTMLButtonElement | null)[]>([]);
	const elapsed = useRef(0);
	const [index, setIndex] = useState(0);
	const [stopped, setStopped] = useState(false);
	// Picking the open row again replays a stage's demo from the start; the stacked cards have nothing to replay.
	const [replay, setReplay] = useState(0);
	const replayable = props.stage !== undefined;
	const [hovered, setHovered] = useState(false);
	const [focused, setFocused] = useState(false);
	const { active, reduced } = usePlayback(rootRef);
	const autoplay = !stopped && !reduced;
	const playing = autoplay && active && !hovered && !focused;
	// Hover, focus and a manual pick pause only the row clock; the demo runs whenever it is on screen.
	const demoPlaying = active && !reduced;
	const view = views[index] ?? views[0]!;
	const viewMs = view.ms ?? rowMs;

	useEffect(() => {
		elapsed.current = 0;
		if (barRef.current) barRef.current.style.transform = "scaleX(0)";
	}, [index]);

	useEffect(() => {
		if (!playing) return;
		let frame = 0;
		let last: number | undefined;
		const tick = (now: number) => {
			elapsed.current += last === undefined ? 0 : Math.max(0, now - last);
			last = now;
			const progress = Math.min(elapsed.current / viewMs, 1);
			if (barRef.current)
				barRef.current.style.transform = `scaleX(${progress})`;
			if (progress >= 1) {
				elapsed.current = 0;
				setIndex((value) => (value + 1) % views.length);
			}
			frame = requestAnimationFrame(tick);
		};
		frame = requestAnimationFrame(tick);
		return () => cancelAnimationFrame(frame);
	}, [playing, viewMs, views.length]);

	function select(next: number) {
		setStopped(true);
		if (next === index && replayable) setReplay((count) => count + 1);
		else setIndex(next);
	}

	function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
		const current = buttonRefs.current.findIndex(
			(button) => button !== null && button === document.activeElement,
		);
		if (current === -1) return;
		const last = views.length - 1;
		const next =
			event.key === "ArrowDown"
				? current === last
					? 0
					: current + 1
				: event.key === "ArrowUp"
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
		buttonRefs.current[next]?.focus();
	}

	function onBlur(event: FocusEvent<HTMLDivElement>) {
		if (!event.currentTarget.contains(event.relatedTarget)) setFocused(false);
	}

	const pictured = view.alt !== undefined;

	return (
		<div
			ref={rootRef}
			onPointerEnter={() => setHovered(true)}
			onPointerLeave={() => setHovered(false)}
			onFocus={() => setFocused(true)}
			onBlur={onBlur}
			// Autoplay swaps rows and stage lines on its own; with anchoring on, the browser follows those
			// changes by scrolling the page out from under the reader.
			className={cn(
				"grid gap-10 [overflow-anchor:none] lg:gap-12",
				columnsClassName,
			)}
		>
			<div className="flex min-w-0 flex-col">
				{header}
				<div
					onKeyDown={onKeyDown}
					className="mt-10 border-t border-fd-border md:mt-12"
				>
					{views.map((item, itemIndex) => {
						const open = itemIndex === index;
						const replays = open && replayable;
						const buttonId = `${baseId}-${item.id}-button`;
						const panelId = `${baseId}-${item.id}-panel`;
						return (
							<div key={item.id} className="relative border-b border-fd-border">
								<h3>
									<button
										ref={(node) => {
											buttonRefs.current[itemIndex] = node;
										}}
										id={buttonId}
										type="button"
										aria-expanded={open}
										aria-controls={panelId}
										aria-disabled={(open && !replayable) || undefined}
										onClick={() => select(itemIndex)}
										className="group flex min-h-14 w-full items-center gap-4 rounded-md text-left outline-none focus-visible:ring-2 focus-visible:ring-brand"
									>
										<span
											aria-hidden="true"
											className={cn(
												"size-3 shrink-0 rounded-full border transition-colors motion-reduce:transition-none",
												open
													? "border-brand bg-brand"
													: "border-fd-muted-foreground/60",
											)}
										/>
										<span
											className={cn(
												"flex-1 font-mono text-xs font-medium tracking-[0.12em] uppercase transition-colors motion-reduce:transition-none",
												open
													? "text-fd-foreground"
													: "text-fd-muted-foreground group-hover:text-fd-foreground",
											)}
										>
											{item.label}
											{replays ? (
												<span className="sr-only"> (replay)</span>
											) : null}
										</span>
										<svg
											aria-hidden="true"
											viewBox="0 0 16 16"
											className={cn(
												"size-4 shrink-0 text-fd-muted-foreground transition-transform motion-reduce:transition-none",
												open && "rotate-180",
											)}
											fill="none"
											stroke="currentColor"
											strokeWidth="1.5"
											strokeLinecap="round"
											strokeLinejoin="round"
										>
											<path d="M4.5 6.5 8 10l3.5-3.5" />
										</svg>
									</button>
								</h3>
								<div
									id={panelId}
									role="region"
									aria-labelledby={buttonId}
									inert={!open}
									className={cn(
										"grid transition-[grid-template-rows] duration-300 ease-out motion-reduce:transition-none",
										open ? "grid-rows-[1fr]" : "grid-rows-[0fr]",
									)}
								>
									<div className="min-h-0 overflow-hidden">
										{/* Every row's text shares the cell, invisible but for this row's, so the open panel is
										    as tall as the tallest one and the section keeps its height when the row changes. */}
										<div className="grid pb-5 pl-7">
											{views.map((other) => (
												<PanelBody
													key={other.id}
													item={other}
													hidden={other.id !== item.id}
												/>
											))}
										</div>
									</div>
								</div>
								{open && autoplay ? (
									<span
										aria-hidden="true"
										className="absolute inset-x-0 -bottom-px h-0.5 overflow-hidden"
									>
										<span
											ref={barRef}
											className="absolute inset-0 origin-left bg-brand"
											style={{ transform: "scaleX(0)" }}
										/>
									</span>
								) : null}
							</div>
						);
					})}
				</div>
			</div>

			<div
				role={pictured ? "img" : undefined}
				aria-label={view.alt}
				className={cn(
					"relative min-w-0",
					props.stage === undefined &&
						"grid place-items-center overflow-hidden",
					stageClassName,
				)}
			>
				{props.stage === undefined
					? props.views.map((item, itemIndex) => {
							const offset = (itemIndex - index + views.length) % views.length;
							const open = offset === 0;
							return (
								<motion.div
									key={item.id}
									inert={!pictured && !open}
									aria-hidden={!pictured && !open ? true : undefined}
									className={cn(
										"col-start-1 row-start-1",
										props.cardClassName,
										item.cardClassName,
										open ? "z-20" : cn("z-10", props.neighbourClassName),
									)}
									initial={false}
									animate={stageSlot(offset, views.length)}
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
						})
					: props.stage(index, demoPlaying, replay)}
			</div>
		</div>
	);
}
