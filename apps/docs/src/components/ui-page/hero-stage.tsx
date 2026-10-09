"use client";

import { motion } from "motion/react";
import {
	useEffect,
	useId,
	useRef,
	useState,
	type ComponentType,
	type FocusEvent,
	type KeyboardEvent,
	type PointerEvent,
} from "react";

import { usePlayback } from "../landing/kit/client";
import { cn } from "../landing/kit/cn";
import { STAGE_EASE, stageSlot } from "../landing/kit/showcase";
import { runAutopilot, SCRIPTS } from "./autopilot";
import { CheckoutDemo } from "./checkout-demo";
import type { ScreenId } from "./copy";
import { InvoicesDemo } from "./invoices-demo";
import { PortalDemo } from "./portal-demo";
import { PricingDemo } from "./pricing-demo";
import { UsageDemo } from "./usage-demo";

import "./hero-stage.css";

const SCREENS: readonly { id: ScreenId; label: string; Demo: ComponentType }[] =
	[
		{ id: "checkout", label: "Checkout", Demo: CheckoutDemo },
		{ id: "pricing", label: "Pricing table", Demo: PricingDemo },
		{ id: "portal", label: "Customer portal", Demo: PortalDemo },
		{ id: "invoices", label: "Invoices", Demo: InvoicesDemo },
		{ id: "usage", label: "Usage", Demo: UsageDemo },
	];

/** Pause on the finished screen before the next tab takes over. */
const HOLD_MS = 1200;

/** Focus that lands this soon after a real key or pointer press was put there by the visitor. */
const VISITOR_FOCUS_MS = 100;

/**
 * Tabs over a stage. While the stage is on screen, a cursor works each live screen and then
 * moves to the next tab; hovering or moving focus into the stage hands the screen to the visitor.
 */
export function HeroStage() {
	const baseId = useId();
	const rootRef = useRef<HTMLDivElement>(null);
	const stageRef = useRef<HTMLDivElement>(null);
	const panelRef = useRef<HTMLDivElement>(null);
	const cursorRef = useRef<HTMLDivElement>(null);
	const tabRefs = useRef<(HTMLButtonElement | null)[]>([]);
	const [current, setCurrent] = useState(0);
	const [run, setRun] = useState(0);
	const [hovering, setHovering] = useState(false);
	const [focused, setFocused] = useState(false);
	const held = useRef({ pointer: false, focus: false });
	const focusInside = useRef(false);
	const lastInput = useRef(Number.NEGATIVE_INFINITY);
	const [progress, setProgress] = useState(0);
	const { active: onScreen, reduced } = usePlayback(rootRef);
	const playing = onScreen && !reduced && !hovering && !focused;
	const count = SCREENS.length;
	const active = SCREENS[current] ?? SCREENS[0]!;

	useEffect(() => {
		const stage = stageRef.current;
		const panel = panelRef.current;
		const cursor = cursorRef.current;
		if (!playing || !stage || !panel || !cursor) return;
		const controller = new AbortController();
		const steps = SCRIPTS[active.id];
		setProgress(0);
		panel.scrollTo({ top: 0 });
		void runAutopilot(
			steps,
			{
				stage,
				panel,
				cursor,
				onStep: (completed) => setProgress(completed / steps.length),
			},
			controller.signal,
		).then(() => {
			if (controller.signal.aborted) return;
			window.setTimeout(() => {
				if (controller.signal.aborted) return;
				setCurrent((index) => (index + 1) % count);
				setRun((value) => value + 1);
			}, HOLD_MS);
		});
		return () => controller.abort();
	}, [playing, active.id, run, count]);

	// The cursor focuses fields itself, so only focus that follows a real press counts as the visitor's.
	useEffect(() => {
		const note = (event: Event) => {
			if (event.isTrusted) lastInput.current = event.timeStamp;
		};
		const types = ["keydown", "pointerdown", "mousedown"] as const;
		for (const type of types) document.addEventListener(type, note, true);
		return () => {
			for (const type of types) document.removeEventListener(type, note, true);
		};
	}, []);

	// Letting go replays the screen from the start, so the cursor never resumes mid-step, and only
	// once both pointer and focus have left, so a demo holding the visitor's focus never remounts.
	function hold(source: "pointer" | "focus", on: boolean) {
		const current = held.current;
		if (current[source] === on) return;
		current[source] = on;
		(source === "pointer" ? setHovering : setFocused)(on);
		if (!on && !current.pointer && !current.focus) setRun((value) => value + 1);
	}

	function select(index: number) {
		setCurrent(index);
		setRun((value) => value + 1);
		tabRefs.current[index]?.focus();
	}

	function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
		const target =
			event.key === "ArrowRight"
				? (current + 1) % count
				: event.key === "ArrowLeft"
					? (current - 1 + count) % count
					: event.key === "Home"
						? 0
						: event.key === "End"
							? count - 1
							: null;
		if (target === null) return;
		event.preventDefault();
		select(target);
	}

	// React delivers pointer events from portals (the network dropdown's page-wide layer) as if
	// they came from inside the stage, so only a pointer really over the stage counts as hovering.
	function onPointerEnter(event: PointerEvent) {
		if (event.pointerType !== "mouse") return;
		const { target } = event;
		if (!(target instanceof Node) || !stageRef.current?.contains(target))
			return;
		hold("pointer", true);
	}

	function onPointerLeave(event: PointerEvent) {
		if (event.pointerType !== "mouse") return;
		hold("pointer", false);
	}

	function onFocus(event: FocusEvent) {
		focusInside.current = true;
		if (event.timeStamp - lastInput.current < VISITOR_FOCUS_MS)
			hold("focus", true);
	}

	// Focus moving into a portaled menu blurs the stage and refocuses it through React in the same
	// task, so the stage only lets go if no focus has come back by the next one.
	function onBlur() {
		focusInside.current = false;
		window.setTimeout(() => {
			if (!focusInside.current) hold("focus", false);
		}, 0);
	}

	function onStageKeyDown(event: KeyboardEvent) {
		if (event.nativeEvent.isTrusted) hold("focus", true);
	}

	return (
		<div ref={rootRef} className="flex flex-col gap-3">
			<div
				role="tablist"
				aria-label="Billing screens"
				onKeyDown={onKeyDown}
				className="grid grid-cols-2 gap-1 rounded-xl border border-fd-border bg-fd-card p-1 md:flex"
			>
				{SCREENS.map((screen, index) => {
					const selected = index === current;
					return (
						<button
							key={screen.id}
							ref={(node) => {
								tabRefs.current[index] = node;
							}}
							id={`${baseId}-tab-${screen.id}`}
							type="button"
							role="tab"
							aria-selected={selected}
							aria-controls={`${baseId}-panel`}
							tabIndex={selected ? 0 : -1}
							onClick={() => select(index)}
							className={cn(
								"inline-flex min-h-10 items-center justify-center gap-2 rounded-lg px-3 text-sm font-medium whitespace-nowrap transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-brand motion-reduce:transition-none md:flex-1",
								selected
									? "bg-fd-muted text-fd-foreground"
									: "text-fd-muted-foreground hover:text-fd-foreground",
							)}
						>
							<TabRing
								selected={selected}
								progress={selected && playing ? progress : 0}
							/>
							{screen.label}
						</button>
					);
				})}
			</div>
			{/* Fixed height so switching screens never moves the page; taller screens scroll inside their card. */}
			<div
				ref={stageRef}
				onPointerEnter={onPointerEnter}
				onPointerLeave={onPointerLeave}
				onFocus={onFocus}
				onBlur={onBlur}
				onKeyDown={onStageKeyDown}
				className="relative isolate grid h-[36rem] grid-rows-[minmax(0,1fr)] overflow-hidden rounded-2xl border border-fd-border bg-fd-muted/40 p-4 sm:h-[41rem] sm:p-6"
			>
				{/* Every screen is a card on the stage; switching slides them like the Studio section. */}
				{SCREENS.map((screen, index) => {
					const offset = (index - current + count) % count;
					const open = offset === 0;
					return (
						<motion.div
							key={screen.id}
							inert={!open}
							aria-hidden={open ? undefined : true}
							className={cn(
								"col-start-1 row-start-1 h-full min-h-0 w-full max-w-5xl justify-self-center",
								open ? "z-20" : "z-10",
							)}
							initial={false}
							animate={stageSlot(offset, count)}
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
							<div
								ref={open ? panelRef : undefined}
								id={open ? `${baseId}-panel` : undefined}
								role={open ? "tabpanel" : undefined}
								aria-labelledby={
									open ? `${baseId}-tab-${screen.id}` : undefined
								}
								tabIndex={open ? 0 : -1}
								className="h-full overflow-y-auto overscroll-contain rounded-xl focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-brand"
							>
								<div className="flex min-h-full items-center justify-center">
									{/* A fresh key each time the screen opens restarts its demo for the cursor. */}
									<screen.Demo key={open ? `${screen.id}-${run}` : screen.id} />
								</div>
							</div>
						</motion.div>
					);
				})}
				<div
					ref={cursorRef}
					aria-hidden="true"
					data-visible={playing ? "" : undefined}
					className="hero-stage__cursor"
				>
					<svg viewBox="0 0 20 20" className="size-5">
						<path
							d="M4 2.5v13.2l3.4-3.1 2.3 5.1 2.2-1-2.3-5h4.6z"
							fill="var(--color-fd-foreground)"
							stroke="var(--color-fd-background)"
							strokeWidth="1.2"
							strokeLinejoin="round"
						/>
					</svg>
				</div>
			</div>
		</div>
	);
}

/** A dot that becomes a filling ring while its screen plays. */
function TabRing({
	selected,
	progress,
}: {
	selected: boolean;
	progress: number;
}) {
	return (
		<svg aria-hidden="true" viewBox="0 0 12 12" className="size-3 -rotate-90">
			<circle
				cx="6"
				cy="6"
				r="4.5"
				fill="none"
				stroke="currentColor"
				strokeOpacity="0.2"
				strokeWidth="1.5"
			/>
			<circle
				cx="6"
				cy="6"
				r="4.5"
				fill="none"
				stroke="var(--color-brand)"
				strokeWidth="1.5"
				pathLength={1}
				strokeDasharray="1"
				strokeDashoffset={selected ? 1 - progress : 1}
				className="transition-[stroke-dashoffset] duration-700 ease-out motion-reduce:transition-none"
			/>
		</svg>
	);
}
