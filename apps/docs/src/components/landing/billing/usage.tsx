"use client";

import NumberFlow from "@number-flow/react";
import { motion } from "motion/react";

import { cn } from "@/components/landing/kit/client";

import { Backdrop, Chip, EASE, Glow, Panel, Stage } from "./ui";
import { useSteps } from "./use-steps";

const DURATIONS = [1800, 1800, 2400] as const;
const VALUES = [1031, 1118, 1204] as const;
const INCLUDED = 2000;
const TICKS = 40;
const DOTS = [0, 1, 2, 3, 4, 5, 6, 7] as const;
const DELAYS = [0, 0.16, 0.52, 0.66, 0.98, 1.22, 1.34, 1.62] as const;
const FORMAT = { useGrouping: true } as const;

export function Usage() {
	const { ref, step, playing, reduced } = useSteps(DURATIONS);
	const animate = !reduced;
	const value = VALUES[step] ?? VALUES[0];
	const filled = Math.round((value / INCLUDED) * TICKS);

	return (
		<Stage ref={ref}>
			<Backdrop />
			<Glow className="top-1/2 left-[36%] size-[560px] -translate-x-1/2 -translate-y-1/2" />
			<div className="absolute inset-0 flex items-center justify-center p-4 md:p-10">
				<div className="grid w-full max-w-[760px] gap-3 md:grid-cols-[1fr_272px] md:items-center md:gap-5 lg:max-w-[920px] lg:grid-cols-[1fr_310px] lg:gap-6">
					<Panel className="p-4 md:p-6 lg:p-7">
						<div className="flex items-center gap-2">
							<span className="font-medium">API calls</span>
							<span className="font-mono text-xs text-fd-muted-foreground">
								api.request
							</span>
							<Chip tone="neutral" className="ml-auto">
								<span className="relative flex size-1.5">
									{playing ? (
										<motion.span
											className="absolute inset-0 rounded-full bg-[var(--senly-color-success-subtle-foreground)]"
											animate={{ scale: [1, 2.6], opacity: [0.6, 0] }}
											transition={{
												duration: 1.2,
												repeat: Number.POSITIVE_INFINITY,
												ease: "easeOut",
											}}
										/>
									) : null}
									<span className="relative size-1.5 rounded-full bg-[var(--senly-color-success-subtle-foreground)]" />
								</span>
								Live
							</Chip>
						</div>
						<div
							aria-hidden="true"
							className="relative mt-4 h-9 overflow-hidden rounded-lg border border-dashed border-fd-foreground/15 bg-fd-foreground/[0.02]"
						>
							<span className="absolute inset-y-1.5 right-3 w-px bg-brand/70 shadow-[0_0_10px_rgb(255_88_0/0.8)]" />
							{DOTS.map((dot) => (
								<motion.span
									key={dot}
									className="absolute inset-y-0 left-0 right-3"
									initial={false}
									animate={
										playing
											? { x: ["0%", "100%"], opacity: [0, 1, 1, 0] }
											: { x: `${(dot + 0.5) * 12}%`, opacity: 0.8 }
									}
									transition={
										playing
											? {
													duration: 1.8,
													ease: "linear",
													delay: DELAYS[dot],
													repeat: Number.POSITIVE_INFINITY,
													times: [0, 0.1, 0.9, 1],
												}
											: { duration: 0 }
									}
								>
									<span
										className={cn(
											"absolute top-1/2 left-0 -translate-y-1/2 rounded-full",
											dot % 3 === 0
												? "size-2 bg-brand shadow-[0_0_8px_rgb(255_88_0/0.7)]"
												: "size-1.5 bg-fd-foreground/55",
										)}
									/>
								</motion.span>
							))}
						</div>
						<div className="mt-5 flex items-baseline gap-2">
							<NumberFlow
								value={value}
								locales="en-US"
								format={FORMAT}
								animated={animate}
								className="font-display text-5xl font-semibold tracking-tight tabular-nums lg:text-6xl"
							/>
							<span className="text-fd-muted-foreground">this period</span>
						</div>
						<div
							aria-hidden="true"
							className="mt-4 flex h-7 gap-[3px] lg:mt-5 lg:h-10"
						>
							{Array.from({ length: TICKS }, (_, index) => (
								<span
									key={index}
									className={cn(
										"flex-1 rounded-[2px] transition-colors duration-300",
										index < filled
											? index >= filled - 3
												? "bg-brand"
												: "bg-brand/55"
											: "bg-fd-foreground/10",
									)}
									style={{
										transitionDelay: animate ? `${(index % 6) * 30}ms` : "0ms",
									}}
								/>
							))}
						</div>
						<div className="mt-2 flex justify-between text-[11px] text-fd-muted-foreground tabular-nums">
							<span>0</span>
							<span>2,000 included</span>
						</div>
					</Panel>
					<Panel className="p-4">
						<div className="flex items-center justify-between">
							<span className="font-medium">Upcoming invoice</span>
							<Chip tone="neutral">Draft</Chip>
						</div>
						<ul className="mt-3 flex flex-col text-fd-muted-foreground">
							<li className="flex justify-between border-b border-fd-border py-2.5">
								<span>Pro plan × 1</span>
								<span className="tabular-nums">Monthly</span>
							</li>
							<li className="relative -mx-2 flex justify-between overflow-hidden rounded-md border-b border-fd-border px-2 py-2.5 text-fd-foreground">
								<motion.span
									key={value}
									aria-hidden="true"
									className="absolute inset-0 bg-brand/12"
									initial={animate ? { opacity: 1 } : false}
									animate={{ opacity: 0 }}
									transition={{ duration: 0.9, ease: EASE }}
								/>
								<span className="relative flex items-baseline gap-1 tabular-nums">
									API calls ×{" "}
									<NumberFlow
										value={value}
										locales="en-US"
										format={FORMAT}
										animated={animate}
									/>
								</span>
								<span className="relative text-fd-muted-foreground">
									Metered
								</span>
							</li>
							<li className="flex justify-between py-2.5">
								<span>Period</span>
								<span className="tabular-nums">Oct 1 – Oct 31</span>
							</li>
						</ul>
					</Panel>
				</div>
			</div>
		</Stage>
	);
}
