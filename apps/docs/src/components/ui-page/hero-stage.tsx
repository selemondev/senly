"use client";

import "@senly/react/styles.css";
import { motion } from "motion/react";
import {
	useEffect,
	useId,
	useLayoutEffect,
	useRef,
	useState,
	type ComponentType,
	type FocusEvent,
	type KeyboardEvent,
	type PointerEvent,
	type ReactNode,
	type RefObject,
} from "react";

import { AutopilotCursor, usePlayback } from "../landing/kit/client";
import { cn } from "../landing/kit/cn";
import { STAGE_EASE } from "../landing/kit/showcase";
import { nextTabIndex } from "../landing/kit/tabs";
import { runAutopilot, SCRIPTS } from "./autopilot";
import { CheckoutDemo } from "./checkout-demo";
import type { ScreenId } from "./copy";
import { InvoicesDemo } from "./invoices-demo";
import { PortalDemo } from "./portal-demo";
import { PricingDemo } from "./pricing-demo";
import { UsageDemo } from "./usage-demo";

import "./hero-stage.css";

const SCREENS: readonly {
	id: ScreenId;
	label: string;
	short: string;
	Demo: ComponentType;
}[] = [
	{ id: "checkout", label: "Checkout", short: "Checkout", Demo: CheckoutDemo },
	{
		id: "pricing",
		label: "Pricing table",
		short: "Pricing",
		Demo: PricingDemo,
	},
	{ id: "portal", label: "Customer portal", short: "Portal", Demo: PortalDemo },
	{ id: "invoices", label: "Invoices", short: "Invoices", Demo: InvoicesDemo },
	{ id: "usage", label: "Usage", short: "Usage", Demo: UsageDemo },
];

const HOLD_MS = 1200;

const VISITOR_FOCUS_MS = 100;

const MAX_WIDTH = 1024;

const BEZEL = 8;

const GUTTER = 4;

interface Cell {
	width: number;
	height: number;
}

function slot(offset: number, count: number) {
	if (offset === 0)
		return { x: "0%", scale: 1, opacity: 1, filter: "blur(0px)" };
	if (offset === 1)
		return { x: "107%", scale: 0.94, opacity: 0.55, filter: "blur(2px)" };
	if (offset === count - 1)
		return { x: "-107%", scale: 0.94, opacity: 0.55, filter: "blur(2px)" };
	return {
		x: offset <= count / 2 ? "214%" : "-214%",
		scale: 0.94,
		opacity: 0,
		filter: "blur(2px)",
	};
}

export function HeroStage() {
	const baseId = useId();
	const rootRef = useRef<HTMLDivElement>(null);
	const stageRef = useRef<HTMLDivElement>(null);
	const cellRef = useRef<HTMLDivElement>(null);
	const panelRef = useRef<HTMLDivElement>(null);
	const cursorRef = useRef<HTMLDivElement>(null);
	const tabRefs = useRef<(HTMLButtonElement | null)[]>([]);
	const [current, setCurrent] = useState(0);
	const [run, setRun] = useState(0);
	const [hovering, setHovering] = useState(false);
	const [focused, setFocused] = useState(false);
	const [cell, setCell] = useState<Cell | null>(null);
	const held = useRef({ pointer: false, focus: false });
	const focusInside = useRef(false);
	const lastInput = useRef(Number.NEGATIVE_INFINITY);
	const [progress, setProgress] = useState(0);
	const { active: onScreen, reduced } = usePlayback(rootRef);
	const playing = onScreen && !reduced && !hovering && !focused;
	const count = SCREENS.length;
	const active = SCREENS[current] ?? SCREENS[0]!;

	useLayoutEffect(() => {
		const node = cellRef.current;
		if (!node) return;
		const observer = new ResizeObserver(([entry]) => {
			if (!entry) return;
			const { width, height } = entry.contentRect;
			setCell((previous) =>
				previous?.width === width && previous.height === height
					? previous
					: { width, height },
			);
		});
		observer.observe(node);
		return () => observer.disconnect();
	}, []);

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
		const target = nextTabIndex(event.key, current, count);
		if (target === null) return;
		event.preventDefault();
		select(target);
	}

	function onPointerEnter(event: PointerEvent) {
		if (event.pointerType !== "mouse") return;
		const { target } = event;
		if (!(target instanceof Node) || !cellRef.current?.contains(target)) return;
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

	function onBlur() {
		focusInside.current = false;
		window.setTimeout(() => {
			if (!focusInside.current) hold("focus", false);
		}, 0);
	}

	function onStageKeyDown(event: KeyboardEvent) {
		if (event.nativeEvent.isTrusted) hold("focus", true);
	}

	const motionTransition = reduced
		? { duration: 0 }
		: {
				duration: 0.7,
				ease: STAGE_EASE,
				opacity: { duration: 0.45, ease: STAGE_EASE },
			};

	return (
		<div ref={rootRef} className="flex flex-col items-center">
			<div
				role="tablist"
				aria-label="Billing screens"
				onKeyDown={onKeyDown}
				className="hero-stage__ring relative z-30 -mb-6 grid w-[min(100%-2rem,54rem)] grid-cols-5 gap-0.5 rounded-[14px] bg-fd-card p-1"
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
								"group relative isolate inline-flex h-10 min-w-0 items-center justify-center gap-2 rounded-[10px] px-1 text-xs font-medium whitespace-nowrap transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-brand motion-reduce:transition-none sm:px-3 sm:text-sm",
								selected
									? "text-fd-foreground"
									: "text-fd-muted-foreground hover:text-fd-foreground",
							)}
						>
							{selected ? (
								<motion.span
									layoutId={`${baseId}-pill`}
									aria-hidden="true"
									className="hero-stage__pill absolute inset-0 -z-10 rounded-[inherit]"
									transition={
										reduced
											? { duration: 0 }
											: { duration: 0.2, ease: [0.22, 1, 0.36, 1] }
									}
								/>
							) : null}
							<TabRing
								selected={selected}
								progress={selected && playing ? progress : 0}
							/>
							<span className="truncate sm:hidden">{screen.short}</span>
							<span className="hidden truncate sm:inline">{screen.label}</span>
						</button>
					);
				})}
			</div>
			<div
				ref={stageRef}
				onPointerEnter={onPointerEnter}
				onPointerLeave={onPointerLeave}
				onFocus={onFocus}
				onBlur={onBlur}
				onKeyDown={onStageKeyDown}
				className="hero-stage relative isolate h-[34rem] w-[calc(100%-1.5rem)] max-w-[96rem] overflow-hidden rounded-3xl border border-fd-border px-4 pt-10 pb-6 sm:h-[40rem] sm:w-[calc(100%-3rem)] sm:pt-11 sm:pb-8 lg:h-[48rem] lg:pt-12 lg:pb-10"
			>
				<div
					ref={cellRef}
					className="grid h-full grid-cols-[minmax(0,1fr)] grid-rows-[minmax(0,1fr)] items-center justify-items-center"
				>
					{SCREENS.map((screen, index) => {
						const offset = (index - current + count) % count;
						const open = offset === 0;
						return (
							<motion.div
								key={screen.id}
								inert={!open}
								aria-hidden={open ? undefined : true}
								className={cn(
									"col-start-1 row-start-1 flex max-h-full w-full max-w-full items-center justify-center self-stretch",
									open ? "z-20" : "z-10",
								)}
								initial={false}
								animate={slot(offset, count)}
								transition={motionTransition}
							>
								<Frame
									cell={cell}
									open={open}
									panelRef={open ? panelRef : undefined}
									panelId={open ? `${baseId}-panel` : undefined}
									labelledBy={open ? `${baseId}-tab-${screen.id}` : undefined}
								>
									<screen.Demo key={open ? `${screen.id}-${run}` : screen.id} />
								</Frame>
							</motion.div>
						);
					})}
				</div>
				<div
					aria-hidden="true"
					className="hero-stage__fade pointer-events-none absolute inset-y-0 left-0 z-[15] w-10 sm:w-20 lg:w-40"
				/>
				<div
					aria-hidden="true"
					className="hero-stage__fade hero-stage__fade--end pointer-events-none absolute inset-y-0 right-0 z-[15] w-10 sm:w-20 lg:w-40"
				/>
				<div
					ref={cursorRef}
					aria-hidden="true"
					data-visible={playing ? "" : undefined}
					className="hero-stage__cursor"
				>
					<AutopilotCursor />
				</div>
			</div>
		</div>
	);
}

function Frame({
	cell,
	open,
	panelRef,
	panelId,
	labelledBy,
	children,
}: {
	cell: Cell | null;
	open: boolean;
	panelRef: RefObject<HTMLDivElement | null> | undefined;
	panelId: string | undefined;
	labelledBy: string | undefined;
	children: ReactNode;
}) {
	const contentRef = useRef<HTMLDivElement>(null);
	const [natural, setNatural] = useState(0);

	useLayoutEffect(() => {
		const node = contentRef.current;
		if (!node) return;
		const observer = new ResizeObserver(() => setNatural(node.offsetHeight));
		observer.observe(node);
		return () => observer.disconnect();
	}, []);

	useLayoutEffect(() => {
		const scroller = contentRef.current?.parentElement;
		if (open && scroller) scroller.scrollTop = 0;
	}, [open]);

	const width = cell ? Math.min(cell.width, MAX_WIDTH) - BEZEL * 2 : null;
	const room = cell ? cell.height - BEZEL * 2 : 0;
	const fits = width !== null && natural > 0 && natural <= room;
	const cellKey = cell ? `${cell.width}:${cell.height}` : "";
	const [anchor, setAnchor] = useState<{
		cellKey: string;
		open: boolean;
		height: number;
	} | null>(null);
	if (fits && (anchor?.cellKey !== cellKey || (open && !anchor.open))) {
		setAnchor({ cellKey, open, height: natural });
	} else if (anchor?.open && !open) {
		setAnchor({ ...anchor, open });
	}
	const held =
		fits && anchor?.cellKey === cellKey
			? Math.max(natural, anchor.height)
			: null;
	const top =
		held === null || anchor === null
			? null
			: Math.min((room - anchor.height) / 2, room - held);

	return (
		<div
			className="hero-stage__frame hero-stage__ring flex max-h-full max-w-full rounded-[18px]"
			style={{
				padding: BEZEL,
				width: cell ? undefined : `min(100%, ${MAX_WIDTH}px)`,
				height: !fits && cell ? cell.height : undefined,
				minHeight: held === null ? undefined : held + BEZEL * 2,
				alignSelf:
					top !== null ? "flex-start" : open && !cell ? "stretch" : undefined,
				marginTop: top ?? undefined,
			}}
		>
			<div
				ref={panelRef}
				id={panelId}
				role={open ? "tabpanel" : undefined}
				aria-labelledby={labelledBy}
				tabIndex={open ? 0 : -1}
				className={cn(
					"min-h-0 rounded-[10px] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand",
					!fits && "scrollbar-subtle h-full overflow-y-auto overscroll-contain",
					cell === null && "w-full",
				)}
				style={fits && width !== null ? { width } : undefined}
			>
				<div
					ref={contentRef}
					style={{
						width: width ?? undefined,
						padding: GUTTER,
					}}
				>
					{children}
				</div>
			</div>
		</div>
	);
}

function TabRing({
	selected,
	progress,
}: {
	selected: boolean;
	progress: number;
}) {
	return (
		<svg
			aria-hidden="true"
			viewBox="0 0 12 12"
			className="hidden size-3 shrink-0 -rotate-90 sm:block"
		>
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
