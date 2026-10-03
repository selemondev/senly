"use client";

import { AnimatePresence, motion } from "motion/react";

import { cn } from "@/components/landing/kit/client";

import { AcmeIcon, POP } from "./ui";

export function Phone({
	notified,
	animate,
	className,
}: {
	notified: boolean;
	animate: boolean;
	className?: string;
}) {
	return (
		<div
			className={cn(
				"relative h-[460px] w-[228px] shrink-0 rounded-[46px] border-[1.5px] border-fd-foreground/25 bg-fd-background p-[7px] shadow-[0_40px_80px_-40px_rgb(0_0_0/0.7)]",
				className,
			)}
		>
			<span
				aria-hidden="true"
				className="absolute -left-[3px] top-[92px] h-7 w-[3px] rounded-l border-[1.5px] border-r-0 border-fd-foreground/25"
			/>
			<span
				aria-hidden="true"
				className="absolute -left-[3px] top-[134px] h-12 w-[3px] rounded-l border-[1.5px] border-r-0 border-fd-foreground/25"
			/>
			<span
				aria-hidden="true"
				className="absolute -left-[3px] top-[192px] h-12 w-[3px] rounded-l border-[1.5px] border-r-0 border-fd-foreground/25"
			/>
			<span
				aria-hidden="true"
				className="absolute -right-[3px] top-[150px] h-16 w-[3px] rounded-r border-[1.5px] border-l-0 border-fd-foreground/25"
			/>
			<div className="relative h-full overflow-hidden rounded-[39px] border border-fd-foreground/10 bg-[linear-gradient(180deg,var(--senly-color-card),var(--senly-color-background))]">
				<div
					aria-hidden="true"
					className="mx-auto mt-3 flex h-[22px] w-[78px] items-center rounded-full border border-fd-foreground/15 bg-fd-foreground/[0.04] px-2"
				>
					<span className="size-2.5 rounded-full border border-fd-foreground/20" />
				</div>
				<p
					aria-hidden="true"
					className="mt-4 text-center font-display text-[52px] font-light leading-none tracking-tight text-fd-foreground/75 tabular-nums md:mt-7 md:text-[64px]"
				>
					9:41
				</p>
				<motion.div
					aria-hidden="true"
					className="absolute inset-0 bg-[#0b0b0d]"
					initial={false}
					animate={{ opacity: notified ? 0 : 0.55 }}
					transition={{ duration: animate ? 0.5 : 0, ease: "easeOut" }}
				/>
				<motion.div
					aria-hidden="true"
					className="absolute inset-x-0 bottom-0 h-2/3 bg-[radial-gradient(ellipse_at_bottom,rgb(255_88_0/0.14),transparent_70%)]"
					initial={false}
					animate={{ opacity: notified ? 1 : 0 }}
					transition={{ duration: animate ? 0.6 : 0, ease: "easeOut" }}
				/>
				<div className="absolute inset-x-2.5 top-[112px] md:top-[148px]">
					<AnimatePresence initial={false}>
						{notified ? (
							<motion.div
								key="notification"
								initial={animate ? { opacity: 0, y: -18, scale: 0.94 } : false}
								animate={{ opacity: 1, y: 0, scale: 1 }}
								exit={animate ? { opacity: 0, scale: 0.96 } : { opacity: 0 }}
								transition={animate ? POP : { duration: 0 }}
								className="flex gap-2.5 rounded-[18px] border border-white/10 bg-[#232328]/95 p-2.5 text-white shadow-[0_16px_32px_-12px_rgb(0_0_0/0.6),inset_0_1px_0_rgb(255_255_255/0.06)] backdrop-blur"
							>
								<AcmeIcon className="size-9" />
								<div className="min-w-0 flex-1">
									<div className="flex items-baseline justify-between gap-2">
										<p className="text-[13px] font-semibold leading-5">Acme</p>
										<p className="text-[11px] text-white/60">now</p>
									</div>
									<p className="text-[12px] leading-4 text-white/70">
										Payment received. Pro is now active.
									</p>
								</div>
							</motion.div>
						) : null}
					</AnimatePresence>
				</div>
				<div
					aria-hidden="true"
					className="absolute inset-x-7 bottom-7 flex justify-between"
				>
					<span className="grid size-11 place-items-center rounded-full border border-fd-foreground/15 bg-fd-foreground/[0.03]">
						<svg
							viewBox="0 0 16 16"
							fill="none"
							stroke="currentColor"
							strokeWidth="1.2"
							className="size-4 text-fd-foreground/50"
						>
							<path d="M5.5 2h5v2.5L9 7v7H7V7L5.5 4.5z" />
						</svg>
					</span>
					<span className="grid size-11 place-items-center rounded-full border border-fd-foreground/15 bg-fd-foreground/[0.03]">
						<svg
							viewBox="0 0 16 16"
							fill="none"
							stroke="currentColor"
							strokeWidth="1.2"
							className="size-4 text-fd-foreground/50"
						>
							<path d="M2 5.5h2.5L6 4h4l1.5 1.5H14V13H2z" />
							<circle cx="8" cy="9" r="2.2" />
						</svg>
					</span>
				</div>
				<span
					aria-hidden="true"
					className="absolute bottom-2 left-1/2 h-1 w-24 -translate-x-1/2 rounded-full bg-fd-foreground/30"
				/>
			</div>
		</div>
	);
}
