"use client";

import { AnimatePresence, motion } from "motion/react";
import {
	useEffect,
	useId,
	useRef,
	useState,
	type CSSProperties,
	type KeyboardEvent,
} from "react";

import { cn, CommandChip, usePlayback } from "./kit/client";
import { Section } from "./kit/section";

const COMMAND = "bunx senly-studio";
const STUDIO_URL = "http://127.0.0.1:4983";
const TYPE_START = 200;
const TYPE_STEP = 30;
const RUN_AT = TYPE_START + COMMAND.length * TYPE_STEP + 80;
const OPEN_AT = RUN_AT;
const OPEN_SETTLE = 700;
const TAB_MS = 5000;
const EASE = [0.22, 1, 0.36, 1] as const;

type Box = { left: number; top: number; width: number; height: number };

type Pan = { phone: number; tablet: number };

const VIEWS: {
	id: string;
	label: string;
	src: string;
	alt: string;
	spot: Box;
	pan: Pan;
}[] = [
	{
		id: "events",
		label: "Events",
		src: "/home/studio-events",
		alt: "Senly Studio Events view: a table of recent events such as customer.created, invoice.paid and subscription.updated, each with its object, failed attempts, ID and time, with a filter and a Watch live events button.",
		spot: { left: 1.5, top: 16.4, width: 97, height: 4 },
		pan: { phone: 0.5, tablet: 0 },
	},
	{
		id: "webhooks",
		label: "Webhooks",
		src: "/home/studio-webhooks",
		alt: "Senly Studio Webhooks view: every delivery to your endpoints with its status (Succeeded, Retrying, Failed, Pending), response code, attempts, duration and next retry, filterable by status, endpoint and time.",
		spot: { left: 42.1, top: 16.4, width: 15.6, height: 75 },
		pan: { phone: 41, tablet: 20 },
	},
	{
		id: "usage",
		label: "Usage",
		src: "/home/studio-usage",
		alt: "Senly Studio Usage view: the meters API calls (sum of quantity, active) and SMS sent (count, inactive) with their event names and slugs, and a Create meter button.",
		spot: { left: 1.4, top: 20.4, width: 97.2, height: 4 },
		pan: { phone: 0.5, tablet: 0 },
	},
	{
		id: "palette",
		label: "Command palette",
		src: "/home/studio-palette",
		alt: "Senly Studio command palette open over the Usage view, listing actions such as Go to Customers, Go to Products and Go to Prices with their keyboard shortcuts.",
		spot: { left: 34.4, top: 27.2, width: 31.1, height: 45.5 },
		pan: { phone: 36, tablet: 18.75 },
	},
];

export function Studio() {
	return (
		<Section
			id="studio"
			label="Studio"
			title="Your billing, at a glance."
			lede="One command opens every customer, invoice and event in your browser. Nothing to deploy."
			actionSlot={<CommandChip command={COMMAND} />}
		>
			<StudioShowcase />
		</Section>
	);
}

function StudioShowcase() {
	const baseId = useId();
	const rootRef = useRef<HTMLDivElement>(null);
	const barRef = useRef<HTMLSpanElement>(null);
	const tabRefs = useRef<(HTMLButtonElement | null)[]>([]);
	const introMs = useRef(0);
	const tourMs = useRef(0);
	const [typed, setTyped] = useState(COMMAND.length);
	const [ran, setRan] = useState(true);
	const [open, setOpen] = useState(true);
	const [index, setIndex] = useState(0);
	const [stopped, setStopped] = useState(false);
	const { active, reduced } = usePlayback(rootRef);

	const shownTyped = reduced ? COMMAND.length : typed;
	const shownRan = reduced || ran;
	const shownOpen = reduced || open;
	const touring = shownOpen && !stopped && !reduced;
	const view = VIEWS[index] ?? VIEWS[0]!;

	useEffect(() => {
		if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
		setTyped(0);
		setRan(false);
		setOpen(false);
	}, []);

	useEffect(() => {
		tourMs.current = 0;
		if (barRef.current) barRef.current.style.transform = "scaleX(0)";
	}, [index]);

	useEffect(() => {
		if (!active || reduced || (open && stopped)) return;
		let frame = 0;
		let last = performance.now();
		const tick = (now: number) => {
			const delta = Math.min(now - last, 1000);
			last = now;
			if (!open) {
				introMs.current += delta;
				const t = introMs.current;
				setTyped(
					Math.max(
						0,
						Math.min(COMMAND.length, Math.floor((t - TYPE_START) / TYPE_STEP)),
					),
				);
				if (t >= RUN_AT) setRan(true);
				if (t >= OPEN_AT) {
					tourMs.current = -OPEN_SETTLE;
					setOpen(true);
					return;
				}
			} else {
				tourMs.current += delta;
				const progress = Math.max(0, Math.min(tourMs.current / TAB_MS, 1));
				if (barRef.current)
					barRef.current.style.transform = `scaleX(${progress})`;
				if (progress >= 1) {
					tourMs.current = 0;
					setIndex((value) => (value + 1) % VIEWS.length);
				}
			}
			frame = requestAnimationFrame(tick);
		};
		frame = requestAnimationFrame(tick);
		return () => cancelAnimationFrame(frame);
	}, [active, reduced, open, stopped]);

	function select(next: number, focus: boolean) {
		setStopped(true);
		setTyped(COMMAND.length);
		setRan(true);
		setOpen(true);
		setIndex(next);
		if (focus) tabRefs.current[next]?.focus();
	}

	function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
		const last = VIEWS.length - 1;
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

	const spring = reduced
		? { duration: 0 }
		: { type: "spring" as const, stiffness: 140, damping: 22, mass: 0.9 };
	const reveal = reduced
		? { duration: 0 }
		: {
				...spring,
				opacity: { duration: 0.25, ease: EASE },
				filter: { duration: 0.25, ease: EASE },
			};

	return (
		<div
			ref={rootRef}
			className="relative isolate overflow-hidden rounded-2xl border border-white/[0.08] bg-[#17171b] shadow-[inset_0_1px_0_rgb(255_255_255/0.06),0_24px_60px_-36px_rgb(0_0_0/0.3)] md:left-1/2 md:w-[min(calc(100vw-2rem),80rem)] md:-translate-x-1/2 dark:shadow-[inset_0_1px_0_rgb(255_255_255/0.06),0_40px_120px_-40px_rgb(0_0_0/0.8)]"
		>
			<div
				aria-hidden="true"
				className="pointer-events-none absolute inset-0 -z-10 bg-[radial-gradient(rgb(255_255_255/0.07)_1px,transparent_1px)] [background-size:22px_22px] [mask-image:radial-gradient(ellipse_80%_70%_at_50%_0%,black,transparent)]"
			/>
			<motion.div
				aria-hidden="true"
				className="pointer-events-none absolute inset-x-0 top-0 -z-10 mx-auto h-[70%] max-w-4xl bg-[radial-gradient(ellipse_50%_55%_at_50%_0%,rgb(255_88_0/0.28),transparent_75%)]"
				initial={false}
				animate={{ opacity: shownOpen ? 1 : 0.45 }}
				transition={{ duration: reduced ? 0 : 0.6 }}
			/>
			<div
				aria-hidden="true"
				className="pointer-events-none absolute inset-x-0 top-0 h-px bg-[linear-gradient(90deg,transparent,rgb(255_88_0/0.7),transparent)]"
			/>

			<div className="px-3 pt-4 sm:px-8 sm:pt-8 lg:px-14 lg:pt-10">
				<div
					role="tablist"
					aria-label="Studio tour"
					onKeyDown={onKeyDown}
					className="mx-auto grid max-w-max grid-cols-2 gap-2 rounded-xl border border-white/[0.08] bg-black/30 p-1 backdrop-blur sm:flex"
				>
					{VIEWS.map((item, itemIndex) => {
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
								onClick={() => select(itemIndex, false)}
								className={cn(
									"relative inline-flex min-h-11 items-center justify-center overflow-hidden rounded-lg px-4 text-sm font-medium whitespace-nowrap transition-colors outline-none focus-visible:ring-2 focus-visible:ring-[#ff5800]",
									selected
										? "bg-white/[0.08] text-white"
										: "text-white/55 hover:text-white",
								)}
							>
								{item.label}
								{selected ? (
									<span
										aria-hidden="true"
										className="absolute inset-x-3 bottom-1 h-0.5 overflow-hidden rounded-full bg-white/10"
									>
										<span
											ref={touring ? barRef : undefined}
											data-autotabs-progress={touring ? "" : undefined}
											className={cn(
												"absolute inset-0 origin-left rounded-full",
												touring ? "bg-[#ff5800]" : "bg-white/40",
											)}
											style={touring ? { transform: "scaleX(0)" } : undefined}
										/>
									</span>
								) : null}
							</button>
						);
					})}
				</div>

				<div className="relative mt-5 sm:mt-8">
					<motion.div
						id={`${baseId}-panel`}
						role="tabpanel"
						aria-labelledby={`${baseId}-tab-${view.id}`}
						tabIndex={0}
						className="relative overflow-hidden rounded-t-xl border border-b-0 border-white/10 bg-[#111114] shadow-[0_-1px_0_rgb(255_255_255/0.04),0_30px_80px_-20px_rgb(0_0_0/0.9)] outline-none focus-visible:ring-2 focus-visible:ring-[#ff5800]"
						style={{ transformOrigin: "30% 100%" }}
						initial={false}
						animate={
							shownOpen
								? { opacity: 1, scale: 1, y: 0, filter: "blur(0px)" }
								: { opacity: 0.14, scale: 0.94, y: 28, filter: "blur(6px)" }
						}
						transition={reveal}
					>
						<div className="flex h-9 items-center gap-3 border-b border-white/[0.08] bg-[#1b1b20] px-3 sm:h-10 sm:px-4">
							<span aria-hidden="true" className="flex shrink-0 gap-1.5">
								<span className="size-2.5 rounded-full bg-white/20" />
								<span className="size-2.5 rounded-full bg-white/20" />
								<span className="size-2.5 rounded-full bg-white/20" />
							</span>
							<span className="mx-auto flex h-6 min-w-0 items-center gap-2 rounded-md bg-white/[0.06] px-3 font-mono text-[11px] text-white/60 sm:w-72 sm:justify-center sm:text-xs">
								<span
									aria-hidden="true"
									className="size-1.5 shrink-0 rounded-full bg-[var(--senly-color-success,#22c55e)]"
								/>
								<span className="truncate">127.0.0.1:4983</span>
							</span>
							<span aria-hidden="true" className="hidden w-[46px] sm:block" />
						</div>
						<div className="relative aspect-[4/9] overflow-hidden sm:aspect-square lg:aspect-[4/3] xl:aspect-[1.6]">
							<div
								className={cn(
									"absolute inset-x-0 top-0 aspect-[1.6] origin-top-left [transform:scale(3.6)_translateX(var(--pan-phone))] sm:[transform:scale(1.6)_translateX(var(--pan-tablet))] lg:[transform:scale(1.2)_translateX(-8.333%)] xl:[transform:none]",
									!reduced && "transition-transform duration-500 ease-out",
								)}
								style={
									{
										"--pan-phone": `-${view.pan.phone}%`,
										"--pan-tablet": `-${view.pan.tablet}%`,
									} as CSSProperties
								}
							>
								{VIEWS.map((item, itemIndex) => {
									const selected = itemIndex === index;
									return (
										<img
											key={item.id}
											src={`${item.src}.webp`}
											srcSet={`${item.src}-1200.webp 1200w, ${item.src}.webp 2880w`}
											sizes="(max-width: 639px) 600px, (max-width: 1279px) 100vw, 1168px"
											alt={selected ? item.alt : ""}
											aria-hidden={selected ? undefined : true}
											width={2880}
											height={1800}
											decoding="async"
											loading="lazy"
											className={cn(
												"absolute inset-0 size-full select-none",
												!reduced && "transition-opacity duration-500",
												selected ? "opacity-100" : "opacity-0",
											)}
										/>
									);
								})}
								<AnimatePresence initial={false}>
									{shownOpen ? (
										<motion.span
											key={view.id}
											aria-hidden="true"
											className={cn(
												"pointer-events-none absolute rounded-md ring-1 ring-[#ff5800]/80",
												view.id === "palette"
													? "rounded-xl ring-[#ff5800]/40 shadow-[0_0_80px_rgb(255_88_0/0.25)]"
													: "bg-[#ff5800]/[0.07] shadow-[0_0_32px_rgb(255_88_0/0.3)]",
											)}
											style={{
												left: `${view.spot.left}%`,
												top: `${view.spot.top}%`,
												width: `${view.spot.width}%`,
												height: `${view.spot.height}%`,
											}}
											initial={reduced ? false : { opacity: 0, scale: 0.98 }}
											animate={{ opacity: 1, scale: 1 }}
											exit={{
												opacity: 0,
												transition: { duration: reduced ? 0 : 0.2 },
											}}
											transition={{
												duration: reduced ? 0 : 0.45,
												delay: reduced ? 0 : 0.55,
												ease: EASE,
											}}
										/>
									) : null}
								</AnimatePresence>
							</div>
						</div>
					</motion.div>

					<div
						aria-hidden="true"
						className="pointer-events-none absolute inset-x-0 bottom-0 h-24 bg-linear-to-t from-[#17171b] to-transparent sm:h-32"
					/>

					<div
						aria-hidden="true"
						className={cn(
							"pointer-events-none absolute inset-0 flex p-3 sm:p-6 lg:p-8",
							shownOpen
								? "items-end justify-start max-sm:opacity-0"
								: "items-start justify-center pt-12 sm:pt-[10%]",
							!reduced && "transition-opacity duration-300",
						)}
					>
						<motion.div
							layout={!reduced}
							transition={spring}
							className={cn(
								"w-full max-w-[420px] origin-top overflow-hidden rounded-xl border border-white/10 bg-[#0c0c0f]/95 font-mono text-[12px] leading-relaxed text-white/80 shadow-[0_24px_60px_-12px_rgb(0_0_0/0.9),inset_0_1px_0_rgb(255_255_255/0.06)] backdrop-blur sm:text-[13px]",
								!shownOpen && "sm:scale-[1.25]",
								!reduced && "transition-[scale] duration-500 ease-out",
							)}
						>
							<div className="flex h-8 items-center gap-3 border-b border-white/[0.08] px-3">
								<span className="flex gap-1.5">
									<span className="size-2 rounded-full bg-white/20" />
									<span className="size-2 rounded-full bg-white/20" />
									<span className="size-2 rounded-full bg-white/20" />
								</span>
								<span className="text-[11px] text-white/60">Terminal</span>
							</div>
							<div className="px-4 py-3">
								<p className="whitespace-nowrap">
									<span className="text-white/60">~/acme $ </span>
									<span className="text-white">
										{COMMAND.slice(0, shownTyped)}
									</span>
									{shownRan ? null : <Cursor blink={active && !reduced} />}
								</p>
								<p
									className={cn(
										"mt-1 text-white/70",
										!reduced && "transition-opacity duration-200",
										shownRan ? "opacity-100" : "opacity-0",
									)}
								>
									Senly Studio running at{" "}
									<span className="text-[#ff7a33] underline decoration-[#ff5800]/50 underline-offset-2">
										{STUDIO_URL}
									</span>
								</p>
								<p
									className={cn(
										"mt-1 whitespace-nowrap",
										shownRan ? "opacity-100" : "opacity-0",
									)}
								>
									<span className="text-white/60">~/acme $ </span>
									{shownRan ? <Cursor blink={active && !reduced} /> : null}
								</p>
							</div>
						</motion.div>
					</div>
				</div>
			</div>
		</div>
	);
}

function Cursor({ blink }: { blink: boolean }) {
	return (
		<motion.span
			aria-hidden="true"
			className="ml-px inline-block h-[1.1em] w-[0.55em] translate-y-[0.2em] bg-white/80"
			animate={blink ? { opacity: [1, 1, 0, 0] } : { opacity: 1 }}
			transition={
				blink
					? {
							duration: 1,
							times: [0, 0.5, 0.5, 1],
							repeat: Infinity,
							ease: "linear",
						}
					: { duration: 0 }
			}
		/>
	);
}
