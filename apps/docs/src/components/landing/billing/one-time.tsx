"use client";

import { AnimatePresence, motion } from "motion/react";

import { cn } from "@/components/landing/kit/client";

import { Phone } from "./phone";
import {
	AcmeIcon,
	Activity,
	Backdrop,
	CheckIcon,
	EASE,
	Glow,
	Panel,
	POP,
	Stage,
	StatusChip,
	Swap,
} from "./ui";
import { useSteps } from "./use-steps";

const DURATIONS = [1500, 900, 3500] as const;
const FEED_COUNT = [1, 2, 4] as const;
const EVENTS = [
	{
		id: "session",
		label: "Checkout started",
		event: "checkout_session.created",
	},
	{
		id: "intent",
		label: "Payment started",
		event: "payment_intent.created",
	},
	{
		id: "succeeded",
		label: "Payment succeeded",
		event: "payment_intent.succeeded",
	},
	{ id: "granted", label: "Pro unlocked", event: "benefit_grant.granted" },
] as const;

export function OneTime() {
	const { ref, step, playing, reduced } = useSteps(DURATIONS);
	const paid = step === 2;
	const animate = !reduced;

	return (
		<Stage ref={ref}>
			<Backdrop />
			<motion.div
				aria-hidden="true"
				className="absolute top-[78%] left-1/2 size-[440px] -translate-x-1/2 -translate-y-1/2 md:top-[42%] md:left-[70%]"
				initial={false}
				animate={{ opacity: paid ? 1 : 0.4 }}
				transition={{ duration: animate ? 0.6 : 0, ease: EASE }}
			>
				<Glow className="inset-0" />
			</motion.div>
			<div className="absolute inset-0 flex flex-col items-center px-4 pt-4 sm:pt-6 md:flex-row md:justify-center md:px-10 md:pt-0">
				<Activity
					items={EVENTS}
					count={FEED_COUNT[step] ?? 1}
					animate={animate}
					className="mr-5 hidden w-[250px] shrink-0 self-center lg:flex"
				/>
				<Panel className="w-full max-w-[300px] shrink-0 md:self-center">
					<div className="flex items-center gap-2.5 border-b border-fd-border px-4 py-3">
						<AcmeIcon className="size-7" />
						<span className="font-medium">Acme</span>
						<StatusChip
							className="ml-auto"
							tone={paid ? "success" : "warning"}
							label={paid ? "Paid" : "Pending"}
							animate={animate}
						/>
					</div>
					<div className="flex flex-col gap-3 p-4 sm:gap-4">
						<div>
							<p className="text-xs text-fd-muted-foreground">Checkout</p>
							<p className="mt-1 font-display text-xl font-semibold tracking-tight">
								Pro
							</p>
						</div>
						<dl className="grid grid-cols-[1fr_auto] gap-y-2 text-fd-muted-foreground">
							<dt>Plan</dt>
							<dd className="text-right text-fd-foreground">Pro</dd>
							<dt>Access</dt>
							<dd className="flex justify-end">
								<Swap
									id={paid ? "unlocked" : "locked"}
									animate={animate}
									className="justify-items-end"
									from={{ opacity: 0, y: 6 }}
									to={{ opacity: 0, y: -6 }}
								>
									<span
										className={cn(
											"inline-flex items-center gap-1.5",
											paid
												? "text-[var(--senly-color-success-subtle-foreground)]"
												: "text-fd-foreground",
										)}
									>
										<LockIcon open={paid} />
										{paid ? "Unlocked" : "Locked"}
									</span>
								</Swap>
							</dd>
							<dt className="hidden sm:block">Billed to</dt>
							<dd className="hidden text-right text-fd-foreground sm:block">
								Ada Lovelace
							</dd>
						</dl>
						<div className="relative h-11">
							<AnimatePresence mode="popLayout" initial={false}>
								{paid ? (
									<motion.div
										key="paid"
										initial={animate ? { opacity: 0, scale: 0.94 } : false}
										animate={{ opacity: 1, scale: 1 }}
										exit={{ opacity: 0 }}
										transition={animate ? POP : { duration: 0 }}
										className="absolute inset-0 flex items-center justify-center gap-2 rounded-lg border border-[var(--senly-color-success)]/40 bg-[var(--senly-color-success-subtle)] font-medium text-[var(--senly-color-success-subtle-foreground)]"
									>
										<CheckIcon />
										Paid
									</motion.div>
								) : (
									<motion.div
										key="pay"
										initial={animate ? { opacity: 0 } : false}
										animate={{ opacity: 1, scale: step === 1 ? 0.97 : 1 }}
										exit={{ opacity: 0, scale: 0.97 }}
										transition={{ duration: animate ? 0.18 : 0, ease: EASE }}
										className="absolute inset-0 flex items-center justify-center gap-2 rounded-lg bg-brand font-medium text-[#131316] shadow-[inset_0_1px_0_rgb(255_255_255/0.25)]"
									>
										{step === 1 ? (
											<motion.span
												aria-hidden="true"
												className="size-3.5 rounded-full border-2 border-[#131316]/30 border-t-[#131316]"
												animate={playing ? { rotate: 360 } : undefined}
												transition={{
													duration: 0.7,
													ease: "linear",
													repeat: Number.POSITIVE_INFINITY,
												}}
											/>
										) : null}
										Pay now
									</motion.div>
								)}
							</AnimatePresence>
							{animate ? (
								<motion.svg
									aria-hidden="true"
									viewBox="0 0 20 20"
									className="pointer-events-none absolute left-[58%] top-1/2 size-5 drop-shadow-[0_2px_4px_rgb(0_0_0/0.5)]"
									initial={{ x: 120, y: 70, opacity: 0 }}
									animate={
										step === 0
											? { x: 0, y: 0, opacity: 1, scale: 1 }
											: step === 1
												? { x: 0, y: 0, opacity: 1, scale: 0.82 }
												: { x: 70, y: 60, opacity: 0, scale: 1 }
									}
									transition={{
										duration: step === 1 ? 0.15 : 0.6,
										delay: step === 0 ? 0.35 : 0,
										ease: EASE,
									}}
								>
									<path
										d="M4 2.5v13l3.6-3.4 2.3 5.2 2.2-1-2.3-5.1H15z"
										fill="white"
										stroke="#131316"
										strokeWidth="1.2"
										strokeLinejoin="round"
									/>
								</motion.svg>
							) : null}
						</div>
					</div>
				</Panel>
				<div
					aria-hidden="true"
					className="relative mx-5 hidden h-px w-16 shrink-0 border-t border-dashed border-fd-foreground/20 md:block lg:mx-3 lg:w-10 xl:mx-5 xl:w-16"
				>
					<motion.span
						className="absolute -top-px left-0 h-px w-full origin-left bg-brand"
						initial={false}
						animate={{ scaleX: paid ? 1 : 0 }}
						transition={{ duration: animate ? 0.45 : 0, ease: EASE }}
					/>
					<motion.span
						className="absolute -top-[3px] left-0 h-[5px] w-full"
						initial={false}
						animate={{ x: paid ? "100%" : "0%", opacity: paid ? 1 : 0 }}
						transition={{ duration: animate ? 0.45 : 0, ease: EASE }}
					>
						<span className="absolute left-0 top-0 size-[5px] -translate-x-1/2 rounded-full bg-brand shadow-[0_0_12px_2px_rgb(255_88_0/0.6)]" />
					</motion.span>
				</div>
				<Phone
					notified={paid}
					animate={animate}
					className="mt-5 md:mt-0 md:translate-y-[64px] md:self-end"
				/>
			</div>
		</Stage>
	);
}

function LockIcon({ open }: { open: boolean }) {
	return (
		<svg
			aria-hidden="true"
			viewBox="0 0 16 16"
			fill="none"
			stroke="currentColor"
			strokeWidth="1.5"
			strokeLinecap="round"
			className="size-3.5"
		>
			<rect x="3" y="7" width="10" height="7" rx="1.5" />
			<path
				d={
					open
						? "M5.5 7V5a2.5 2.5 0 0 1 4.9-.7"
						: "M5.5 7V5a2.5 2.5 0 0 1 5 0v2"
				}
			/>
		</svg>
	);
}
