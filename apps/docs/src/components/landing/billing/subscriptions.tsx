"use client";

import { motion } from "motion/react";

import { cn } from "@/components/landing/kit/client";

import {
	Activity,
	Avatar,
	Backdrop,
	EASE,
	Glow,
	Panel,
	Stage,
	StatusChip,
	Swap,
	type Tone,
} from "./ui";
import { useSteps } from "./use-steps";

const DURATIONS = [1800, 1800, 2400] as const;
const FEED_COUNT = [1, 3, 4] as const;
const EVENTS = [
	{ id: "created", label: "Trial started", event: "subscription.created" },
	{
		id: "updated",
		label: "Subscription active",
		event: "subscription.updated",
	},
	{ id: "finalized", label: "Invoice opened", event: "invoice.finalized" },
	{ id: "paid", label: "Invoice paid", event: "invoice.paid" },
] as const;

const PHASES = [
	{ name: "Trial", date: "Sep 3" },
	{ name: "Active", date: "Sep 17" },
	{ name: "Renewed", date: "Oct 17" },
] as const;

const SUBSCRIPTION: { label: string; tone: Tone; period: string }[] = [
	{ label: "Trialing", tone: "neutral", period: "Sep 3 – Sep 17" },
	{ label: "Active", tone: "success", period: "Sep 17 – Oct 17" },
	{ label: "Renewed", tone: "success", period: "Oct 17 – Nov 17" },
];

const INVOICE: { label: string; tone: Tone }[] = [
	{ label: "Draft", tone: "neutral" },
	{ label: "Open", tone: "warning" },
	{ label: "Paid", tone: "success" },
];

export function Subscriptions() {
	const { ref, step, playing, reduced } = useSteps(DURATIONS);
	const animate = !reduced;
	const sub = SUBSCRIPTION[step] ?? SUBSCRIPTION[0]!;
	const invoice = INVOICE[step] ?? INVOICE[0]!;
	const move = { duration: animate && step > 0 ? 0.55 : 0, ease: EASE };

	return (
		<Stage ref={ref}>
			<Backdrop />
			<Glow className="top-[42%] left-[34%] size-[560px] -translate-x-1/2 -translate-y-1/2" />
			<div className="absolute inset-0 flex items-center justify-center p-4 md:p-10">
				<div className="flex w-full max-w-[660px] items-center gap-6 lg:max-w-[920px]">
					<div className="flex min-w-0 flex-1 flex-col gap-3 md:gap-0">
						<Panel className="p-4 md:w-[88%] md:p-6">
							<div className="flex items-center gap-3">
								<Avatar initials="AL" index={0} className="size-9 text-xs" />
								<div className="min-w-0">
									<p className="font-medium whitespace-nowrap">Ada Lovelace</p>
									<p className="text-xs text-fd-muted-foreground">
										Pro · Monthly
									</p>
								</div>
								<StatusChip
									className="ml-auto"
									tone={sub.tone}
									label={sub.label}
									animate={animate}
								/>
							</div>
							<div className="relative mx-2 mt-9 mb-12 md:mx-3">
								<div className="h-px bg-fd-foreground/15" />
								<motion.div
									className="absolute inset-x-0 top-0 h-px origin-left bg-brand shadow-[0_0_8px_rgb(255_88_0/0.7)]"
									initial={false}
									animate={{ scaleX: step / 2 }}
									transition={move}
								/>
								{PHASES.map((phase, index) => {
									const reached = index <= step;
									return (
										<div
											key={phase.name}
											className="absolute top-0"
											style={{ left: `${index * 50}%` }}
										>
											<span
												className={cn(
													"absolute left-0 top-0 size-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full border bg-fd-card transition-colors duration-300",
													reached ? "border-brand" : "border-fd-foreground/30",
												)}
											/>
											<div
												className={cn(
													"absolute top-4 whitespace-nowrap",
													index === 0
														? "left-0 -translate-x-1"
														: index === 2
															? "right-0 translate-x-1 text-right"
															: "left-0 -translate-x-1/2 text-center",
												)}
											>
												<p
													className={cn(
														"text-xs font-medium transition-colors duration-300",
														reached
															? "text-fd-foreground"
															: "text-fd-muted-foreground",
													)}
												>
													{phase.name}
												</p>
												<p className="text-[11px] text-fd-muted-foreground tabular-nums">
													{phase.date}
												</p>
											</div>
										</div>
									);
								})}
								<motion.div
									aria-hidden="true"
									className="absolute inset-x-0 top-0 h-0"
									initial={false}
									animate={{ x: `${step * 50}%` }}
									transition={move}
								>
									<span className="absolute left-0 top-0 grid size-4 -translate-x-1/2 -translate-y-1/2 place-items-center">
										{playing ? (
											<motion.span
												className="absolute inset-0 rounded-full bg-brand"
												animate={{ scale: [1, 2.2], opacity: [0.45, 0] }}
												transition={{
													duration: 1.4,
													ease: "easeOut",
													repeat: Number.POSITIVE_INFINITY,
												}}
											/>
										) : null}
										<span className="size-3 rounded-full border-2 border-fd-card bg-brand shadow-[0_0_14px_3px_rgb(255_88_0/0.45)]" />
									</span>
								</motion.div>
							</div>
							<div className="flex items-center gap-3 border-t border-fd-border pt-3 text-fd-muted-foreground">
								<span>Current period</span>
								<Swap
									id={sub.period}
									animate={animate}
									className="justify-items-start text-fd-foreground tabular-nums"
									from={{ opacity: 0, y: 8 }}
									to={{ opacity: 0, y: -8 }}
								>
									{sub.period}
								</Swap>
							</div>
						</Panel>
						<Panel className="z-10 p-4 md:-mt-12 md:mr-[-8px] md:ml-auto md:w-[300px]">
							<div className="flex items-center gap-2">
								<span className="font-medium">Invoice</span>
								<span className="font-mono text-xs text-fd-muted-foreground">
									INV-0042
								</span>
								<StatusChip
									className="ml-auto"
									tone={invoice.tone}
									label={invoice.label}
									animate={animate}
								/>
							</div>
							<div className="mt-3 flex justify-between text-fd-muted-foreground">
								<span>Pro × 1</span>
								<span className="tabular-nums">Oct 17 – Nov 17</span>
							</div>
							<ol className="mt-4 flex items-center gap-2 text-[11px]">
								{INVOICE.map((state, index) => (
									<li
										key={state.label}
										className="flex flex-1 items-center gap-2 last:flex-none"
									>
										<span
											className={cn(
												"flex items-center gap-1.5 transition-colors duration-300",
												index <= step
													? "text-fd-foreground"
													: "text-fd-muted-foreground/70",
											)}
										>
											<span
												className={cn(
													"size-1.5 rounded-full transition-colors duration-300",
													index < step
														? "bg-fd-foreground/60"
														: index === step
															? "bg-brand"
															: "bg-fd-foreground/20",
												)}
											/>
											{state.label}
										</span>
										{index < INVOICE.length - 1 ? (
											<span className="relative h-px flex-1 bg-fd-foreground/12">
												<motion.span
													className="absolute inset-0 origin-left bg-fd-foreground/50"
													initial={false}
													animate={{ scaleX: index < step ? 1 : 0 }}
													transition={move}
												/>
											</span>
										) : null}
									</li>
								))}
							</ol>
						</Panel>
					</div>
					<Activity
						items={EVENTS}
						count={FEED_COUNT[step] ?? 1}
						animate={animate}
						className="hidden w-[270px] shrink-0 lg:flex"
					/>
				</div>
			</div>
		</Stage>
	);
}
