"use client";

import NumberFlow from "@number-flow/react";
import { AnimatePresence, motion } from "motion/react";
import { useEffect, useState } from "react";

import { cn } from "@/components/landing/kit/client";

import {
	Activity,
	Avatar,
	Backdrop,
	CheckIcon,
	EASE,
	Glow,
	Panel,
	POP,
	Stage,
} from "./ui";
import { useSteps } from "./use-steps";

const DURATIONS = [1700, 700, 3400] as const;
const FILLED = [7, 7, 8] as const;
const TOTAL = 10;
const FEED_COUNT = [1, 1, 3] as const;
const EVENTS = [
	{ id: "alan", label: "Alan joined", event: "subscription_seat.assigned" },
	{ id: "radia", label: "Radia joined", event: "subscription_seat.assigned" },
	{
		id: "updated",
		label: "Plan updated · 8 seats",
		event: "subscription.updated",
	},
] as const;
const INVITE = "radia@acme.dev";
const MEMBERS = [
	{ name: "Ada", initials: "AL" },
	{ name: "Grace", initials: "GH" },
	{ name: "Joan", initials: "JC" },
	{ name: "Linus", initials: "LT" },
	{ name: "Mary", initials: "MK" },
	{ name: "Dennis", initials: "DR" },
	{ name: "Alan", initials: "AT" },
	{ name: "Radia", initials: "RP" },
] as const;

function useTyping(run: boolean, full: boolean) {
	const [count, setCount] = useState(0);
	useEffect(() => {
		if (!run) return;
		setCount(0);
		const timer = window.setInterval(
			() => setCount((value) => Math.min(value + 1, INVITE.length)),
			80,
		);
		return () => window.clearInterval(timer);
	}, [run]);
	return full ? INVITE.length : count;
}

export function Seats() {
	const { ref, step, playing, reduced } = useSteps(DURATIONS);
	const animate = !reduced;
	const filled = FILLED[step] ?? FILLED[0];
	const added = step === 2;
	const typed = useTyping(playing && step === 0, step === 1);
	const draft = added ? "" : INVITE.slice(0, typed);

	return (
		<Stage ref={ref}>
			<Backdrop />
			<Glow className="top-[45%] left-1/2 size-[560px] -translate-x-1/2 -translate-y-1/2" />
			<div className="absolute inset-0 flex items-center justify-center p-4 md:p-8">
				<div className="flex w-full max-w-[580px] items-center gap-6 lg:max-w-[920px]">
					<div className="relative min-w-0 flex-1">
						<Panel className="p-4 md:p-5">
							<div className="flex items-center gap-3">
								<div className="min-w-0">
									<p className="font-medium">Team</p>
									<p className="text-xs text-fd-muted-foreground">Acme · Pro</p>
								</div>
								<p className="ml-auto flex items-baseline gap-1 text-fd-muted-foreground tabular-nums">
									<NumberFlow
										value={filled}
										animated={animate}
										className="font-display text-2xl font-semibold text-fd-foreground"
									/>
									<span>of {TOTAL} seats</span>
								</p>
							</div>
							<div aria-hidden="true" className="mt-3 flex h-1.5 gap-1">
								{Array.from({ length: TOTAL }, (_, index) => (
									<span
										key={index}
										className={cn(
											"flex-1 rounded-full transition-colors duration-300",
											index < filled
												? index === filled - 1 && added
													? "bg-brand"
													: "bg-fd-foreground/45"
												: "bg-fd-foreground/10",
										)}
									/>
								))}
							</div>
							<ul className="mt-5 grid grid-cols-5 gap-x-2 gap-y-3 sm:gap-x-4">
								{Array.from({ length: TOTAL }, (_, index) => {
									const member = MEMBERS[index];
									const taken = member !== undefined && index < filled;
									const newest = taken && index === filled - 1 && added;
									return (
										<li
											key={index}
											className="flex min-w-0 flex-col items-center gap-1.5"
										>
											<span className="relative grid size-10 place-items-center sm:size-12">
												<span className="absolute inset-0 grid place-items-center rounded-full border border-dashed border-fd-foreground/20 text-fd-muted-foreground/60">
													<svg
														aria-hidden="true"
														viewBox="0 0 16 16"
														fill="none"
														stroke="currentColor"
														strokeWidth="1.5"
														strokeLinecap="round"
														className="size-4"
													>
														<path d="M8 3.5v9M3.5 8h9" />
													</svg>
												</span>
												<AnimatePresence initial={false}>
													{taken ? (
														<motion.span
															key="avatar"
															className="absolute inset-0"
															initial={
																animate ? { scale: 0.4, opacity: 0 } : false
															}
															animate={{ scale: 1, opacity: 1 }}
															exit={
																animate
																	? { scale: 0.6, opacity: 0 }
																	: { opacity: 0 }
															}
															transition={animate ? POP : { duration: 0 }}
														>
															<Avatar
																initials={member.initials}
																index={index}
																className={cn(
																	"size-full text-xs sm:text-sm",
																	newest &&
																		"ring-2 ring-brand ring-offset-2 ring-offset-fd-card",
																)}
															/>
														</motion.span>
													) : null}
												</AnimatePresence>
											</span>
											<span
												className={cn(
													"max-w-full truncate text-[11px] transition-colors duration-300 sm:text-xs",
													taken
														? "text-fd-foreground"
														: "text-fd-muted-foreground/60",
												)}
											>
												{taken ? member.name : "Open"}
											</span>
										</li>
									);
								})}
							</ul>
							<div className="mt-5 flex gap-2 border-t border-fd-border pt-4">
								<div className="flex h-9 min-w-0 flex-1 items-center rounded-lg border border-fd-border bg-fd-background px-3">
									{draft ? (
										<span className="truncate">{draft}</span>
									) : (
										<span className="truncate text-fd-muted-foreground/70">
											Email address
										</span>
									)}
									{step === 0 && playing ? (
										<motion.span
											aria-hidden="true"
											className="ml-px h-4 w-px bg-fd-foreground"
											animate={{ opacity: [1, 0] }}
											transition={{
												duration: 0.5,
												repeat: Number.POSITIVE_INFINITY,
												repeatType: "reverse",
											}}
										/>
									) : null}
								</div>
								<motion.span
									className="flex h-9 shrink-0 items-center rounded-lg border border-fd-border bg-fd-secondary px-3 font-medium"
									initial={false}
									animate={{ scale: step === 1 ? 0.95 : 1 }}
									transition={{ duration: animate ? 0.15 : 0, ease: EASE }}
								>
									Add seat
								</motion.span>
							</div>
						</Panel>
						<div className="absolute right-3 -bottom-5 z-10 sm:right-6">
							<AnimatePresence initial={false}>
								{added ? (
									<motion.div
										key="toast"
										initial={
											animate ? { opacity: 0, y: 12, scale: 0.96 } : false
										}
										animate={{ opacity: 1, y: 0, scale: 1 }}
										exit={
											animate
												? {
														opacity: 0,
														y: 6,
														transition: { duration: 0.2, ease: EASE },
													}
												: { opacity: 0 }
										}
										transition={animate ? POP : { duration: 0 }}
										className="flex h-10 items-center gap-2 rounded-full border border-fd-border bg-fd-popover pr-4 pl-2 text-[13px] font-medium whitespace-nowrap shadow-[inset_0_1px_0_rgb(255_255_255/0.06),0_16px_32px_-12px_rgb(0_0_0/0.7)]"
									>
										<span className="grid size-6 place-items-center rounded-full bg-[var(--senly-color-success-subtle)] text-[var(--senly-color-success-subtle-foreground)]">
											<CheckIcon className="size-3" />
										</span>
										Seat added · prorated
									</motion.div>
								) : null}
							</AnimatePresence>
						</div>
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
