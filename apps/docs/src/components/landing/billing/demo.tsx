"use client";

import { AnimatePresence, motion } from "motion/react";
import { useEffect, useRef, useState } from "react";

import { CheckoutDrawer, type CheckoutPhase } from "./checkout";
import { CursorIcon, PauseIcon, PlayIcon } from "./icons";
import { PricingPage } from "./pricing-page";
import { EASE, useSteps } from "./use-steps";

const IDLE = 0;
const MOVE = 1;
const PRESS = 2;
const CHECKOUT = 3;
const WAITING = 4;
const PAID = 5;
const STEP_MS = [2000, 1000, 500, 1500, 1500, 3000] as const;

// The arrow's tip sits this far into the cursor icon.
const TIP = { x: 3, y: 2 };

interface Point {
	x: number;
	y: number;
}

/** Layout centre of `element` relative to `root`; offsets ignore transforms, so a drawer mid-slide reports where it lands. */
function centreWithin(element: HTMLElement, root: HTMLElement): Point {
	let x = element.offsetWidth / 2;
	let y = element.offsetHeight / 2;
	let node: HTMLElement | null = element;
	while (node && node !== root) {
		x += node.offsetLeft;
		y += node.offsetTop;
		const parent: Element | null = node.offsetParent;
		node = parent instanceof HTMLElement ? parent : null;
	}
	return { x, y };
}

function phaseOf(step: number): CheckoutPhase | null {
	if (step === CHECKOUT) return "form";
	if (step === WAITING) return "waiting";
	if (step === PAID) return "paid";
	return null;
}

/** A browser window with Acme's pricing page; a cursor buys Pro and the checkout drawer confirms the payment. */
export function BillingDemo() {
	const [hovered, setHovered] = useState(false);
	const [stopped, setStopped] = useState(false);
	const { ref, step, animate } = useSteps(STEP_MS, hovered || stopped);
	const proButtonRef = useRef<HTMLSpanElement>(null);
	const payButtonRef = useRef<HTMLSpanElement>(null);
	const [size, setSize] = useState<{ width: number; height: number } | null>(
		null,
	);
	const [targets, setTargets] = useState<{ pro?: Point; pay?: Point }>({});

	useEffect(() => {
		const root = ref.current;
		if (!root) return;
		const observer = new ResizeObserver(() =>
			setSize({ width: root.offsetWidth, height: root.offsetHeight }),
		);
		observer.observe(root);
		return () => observer.disconnect();
	}, [ref]);

	useEffect(() => {
		const root = ref.current;
		if (!root || !size) return;
		const pro = proButtonRef.current;
		const pay = payButtonRef.current;
		setTargets((previous) => ({
			pro: pro ? centreWithin(pro, root) : previous.pro,
			pay: pay ? centreWithin(pay, root) : previous.pay,
		}));
	}, [ref, size, step]);

	const phase = phaseOf(step);
	const rest = size
		? { x: size.width * 0.58, y: size.height * 0.9 }
		: undefined;
	const point =
		step === MOVE || step === PRESS
			? targets.pro
			: step === CHECKOUT || step === WAITING
				? targets.pay
				: rest;
	const pressing = step === PRESS || step === WAITING;
	const showCursor =
		animate && point !== undefined && targets.pro !== undefined;

	return (
		<div
			ref={ref}
			className="relative min-w-0"
			onPointerEnter={() => setHovered(true)}
			onPointerLeave={() => setHovered(false)}
		>
			<p className="sr-only">
				A customer picks the Pro plan on a pricing page, pays in the checkout
				drawer, and sees the payment confirmed.
			</p>
			<div aria-hidden="true">
				<div className="relative h-[520px] overflow-hidden rounded-xl border border-fd-border bg-fd-card font-sans antialiased shadow-[var(--senly-shadow-floating)] sm:h-[560px]">
					<div className="relative flex h-8 items-center gap-1.5 border-b border-fd-border bg-fd-muted/50 px-3">
						<span className="size-2.5 rounded-full bg-fd-foreground/10" />
						<span className="size-2.5 rounded-full bg-fd-foreground/10" />
						<span className="size-2.5 rounded-full bg-fd-foreground/10" />
						<p className="absolute inset-x-0 text-center text-[12px] font-medium text-fd-foreground">
							Acme
						</p>
					</div>
					<div className="@container relative h-[calc(100%-2rem)]">
						<PricingPage
							proButtonRef={proButtonRef}
							pressed={step === PRESS}
							animate={animate}
						/>
						<motion.div
							className="absolute inset-0 bg-fd-background/60"
							initial={false}
							animate={{ opacity: phase ? 1 : 0 }}
							transition={{ duration: animate ? 0.35 : 0, ease: EASE }}
						/>
					</div>
				</div>
				<div className="absolute inset-x-0 top-8 bottom-0 overflow-hidden rounded-b-xl font-sans antialiased">
					<AnimatePresence initial={false}>
						{phase ? (
							<CheckoutDrawer
								key="checkout"
								phase={phase}
								payButtonRef={payButtonRef}
								animate={animate}
							/>
						) : null}
					</AnimatePresence>
				</div>
				{showCursor ? (
					<motion.div
						className="pointer-events-none absolute top-0 left-0"
						initial={{ x: point.x - TIP.x, y: point.y - TIP.y, opacity: 0 }}
						animate={{
							x: point.x - TIP.x,
							y: point.y - TIP.y,
							opacity: 1,
							scale: pressing ? [1, 0.82, 1] : 1,
						}}
						transition={{
							default: {
								duration: step === MOVE ? 0.9 : 0.75,
								delay: step === CHECKOUT ? 0.55 : step === IDLE ? 0.3 : 0,
								ease: EASE,
							},
							scale: { duration: 0.35, ease: EASE },
						}}
						style={{ transformOrigin: `${TIP.x}px ${TIP.y}px` }}
					>
						<CursorIcon />
					</motion.div>
				) : null}
			</div>
			{animate ? (
				<button
					type="button"
					onClick={() => setStopped((value) => !value)}
					aria-label={stopped ? "Play animation" : "Pause animation"}
					className="absolute top-1 right-2 grid size-6 place-items-center rounded-md text-fd-muted-foreground transition-colors outline-none hover:text-fd-foreground focus-visible:ring-2 focus-visible:ring-fd-ring motion-reduce:transition-none"
				>
					{stopped ? <PlayIcon /> : <PauseIcon />}
				</button>
			) : null}
		</div>
	);
}
