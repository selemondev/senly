"use client";

import { AnimatePresence, motion } from "motion/react";
import { useId, useState, type ReactNode, type Ref } from "react";

import { cn } from "@/components/landing/kit/client";

export const EASE = [0.33, 1, 0.68, 1] as const;
export const POP = { type: "spring", stiffness: 520, damping: 32 } as const;

export function Stage({
	ref,
	children,
	className,
}: {
	ref: Ref<HTMLDivElement>;
	children: ReactNode;
	className?: string;
}) {
	return (
		<div
			ref={ref}
			className={cn(
				"relative h-[560px] overflow-hidden rounded-xl border border-fd-border bg-fd-background sm:h-[480px] md:h-[440px] lg:h-[460px]",
				className,
			)}
		>
			{children}
		</div>
	);
}

export interface ActivityItem {
	id: string;
	label: string;
	event: string;
}

/** Event log that reveals `items` one by one, newest on top, in a fixed-height card. */
export function Activity({
	items,
	count,
	animate,
	className,
}: {
	items: readonly ActivityItem[];
	count: number;
	animate: boolean;
	className?: string;
}) {
	const [cycle, setCycle] = useState(0);
	const [prev, setPrev] = useState(count);
	if (count !== prev) {
		setPrev(count);
		if (count < prev) setCycle((value) => value + 1);
	}
	const shown = items.slice(0, count).reverse();
	return (
		<Panel className={cn("flex flex-col overflow-hidden", className)}>
			<div className="flex items-center justify-between border-b border-fd-border px-4 py-3">
				<span className="font-medium">Events</span>
				<span className="font-mono text-[11px] text-fd-muted-foreground">
					acme
				</span>
			</div>
			<ul
				className="relative flex flex-col px-2 py-2"
				style={{ height: `${items.length * 52 + 16}px` }}
			>
				<AnimatePresence key={cycle} initial={false}>
					{shown.map((item, index) => (
						<motion.li
							key={item.id}
							layout={animate ? "position" : false}
							initial={animate ? { opacity: 0, y: -10, scale: 0.97 } : false}
							animate={{ opacity: 1, y: 0, scale: 1 }}
							exit={
								animate
									? { opacity: 0, transition: { duration: 0.15 } }
									: { opacity: 0, transition: { duration: 0 } }
							}
							transition={animate ? POP : { duration: 0 }}
							className={cn(
								"flex h-[52px] items-center gap-3 rounded-lg px-2",
								index === 0 && "bg-fd-foreground/[0.04]",
							)}
						>
							<span
								className={cn(
									"grid size-6 shrink-0 place-items-center rounded-full",
									index === 0
										? "bg-[var(--senly-color-success-subtle)] text-[var(--senly-color-success-subtle-foreground)]"
										: "bg-fd-secondary text-fd-muted-foreground",
								)}
							>
								<CheckIcon className="size-3" />
							</span>
							<span className="min-w-0 flex-1">
								<span className="flex items-baseline justify-between gap-2 leading-5">
									<span className="truncate">{item.label}</span>
									<span className="shrink-0 text-[11px] text-fd-muted-foreground">
										{index === 0 ? "now" : `${index * 2}s`}
									</span>
								</span>
								<span className="block truncate font-mono text-[11px] leading-4 text-fd-muted-foreground">
									{item.event}
								</span>
							</span>
						</motion.li>
					))}
				</AnimatePresence>
			</ul>
		</Panel>
	);
}

export function Backdrop({ className }: { className?: string }) {
	const id = `grid-${useId().replace(/[^\w-]/g, "")}`;
	return (
		<div
			aria-hidden="true"
			className={cn("pointer-events-none absolute inset-0", className)}
		>
			<svg className="absolute inset-0 size-full text-fd-foreground opacity-[0.16] [mask-image:radial-gradient(ellipse_at_center,black_30%,transparent_78%)]">
				<defs>
					<pattern id={id} width="44" height="44" patternUnits="userSpaceOnUse">
						<path
							d="M44 0.5H0.5V44"
							fill="none"
							stroke="currentColor"
							strokeDasharray="3 4"
						/>
					</pattern>
				</defs>
				<rect width="100%" height="100%" fill={`url(#${id})`} />
			</svg>
		</div>
	);
}

export function Glow({ className }: { className?: string }) {
	return (
		<div
			aria-hidden="true"
			className={cn(
				"pointer-events-none absolute bg-[radial-gradient(closest-side,rgb(255_88_0/0.16),rgb(255_88_0/0.05)_55%,transparent)]",
				className,
			)}
		/>
	);
}

export function Panel({
	children,
	className,
}: {
	children: ReactNode;
	className?: string;
}) {
	return (
		<div
			className={cn(
				"relative rounded-xl border border-fd-border bg-fd-card text-[13px] text-fd-foreground shadow-[inset_0_1px_0_rgb(255_255_255/0.05),0_1px_2px_rgb(0_0_0/0.2),0_24px_48px_-24px_rgb(0_0_0/0.55)]",
				className,
			)}
		>
			{children}
		</div>
	);
}

export type Tone = "neutral" | "warning" | "success" | "brand";

const TONES: Record<Tone, string> = {
	neutral: "border-fd-border bg-fd-secondary text-fd-muted-foreground",
	warning:
		"border-transparent bg-[var(--senly-color-warning-subtle)] text-[var(--senly-color-warning-subtle-foreground)]",
	success:
		"border-transparent bg-[var(--senly-color-success-subtle)] text-[var(--senly-color-success-subtle-foreground)]",
	brand: "border-brand/30 bg-brand/10 text-brand-text",
};

export function Chip({
	tone,
	children,
	className,
}: {
	tone: Tone;
	children: ReactNode;
	className?: string;
}) {
	return (
		<span
			className={cn(
				"inline-flex h-6 items-center gap-1.5 whitespace-nowrap rounded-full border px-2.5 text-xs font-medium",
				TONES[tone],
				className,
			)}
		>
			{children}
		</span>
	);
}

/** Cross-fades keyed content in one grid cell so the slot keeps the widest child's size. */
export function Swap({
	id,
	animate,
	children,
	className,
	from = { opacity: 0, scale: 0.85 },
	to = { opacity: 0, scale: 0.85 },
}: {
	id: string;
	animate: boolean;
	children: ReactNode;
	className?: string;
	from?: { opacity: number; scale?: number; y?: number };
	to?: { opacity: number; scale?: number; y?: number };
}) {
	return (
		<span className={cn("inline-grid", className)}>
			<AnimatePresence initial={false}>
				<motion.span
					key={id}
					initial={animate ? from : false}
					animate={{ opacity: 1, scale: 1, y: 0 }}
					exit={
						animate
							? { ...to, transition: { duration: 0.15, ease: EASE } }
							: { opacity: 0, transition: { duration: 0 } }
					}
					transition={animate ? POP : { duration: 0 }}
					className="col-start-1 row-start-1 inline-flex"
				>
					{children}
				</motion.span>
			</AnimatePresence>
		</span>
	);
}

export function StatusChip({
	tone,
	label,
	animate,
	className,
}: {
	tone: Tone;
	label: string;
	animate: boolean;
	className?: string;
}) {
	return (
		<Swap
			id={label}
			animate={animate}
			className={cn("justify-items-end", className)}
		>
			<Chip tone={tone}>
				<span aria-hidden="true" className="size-1.5 rounded-full bg-current" />
				{label}
			</Chip>
		</Swap>
	);
}

export function CheckIcon({ className }: { className?: string }) {
	return (
		<svg
			aria-hidden="true"
			viewBox="0 0 16 16"
			fill="none"
			stroke="currentColor"
			strokeWidth="2"
			strokeLinecap="round"
			strokeLinejoin="round"
			className={cn("size-3.5", className)}
		>
			<path d="m3.5 8.5 3 3 6-7" />
		</svg>
	);
}

export function AcmeIcon({ className }: { className?: string }) {
	return (
		<span
			aria-hidden="true"
			className={cn(
				"grid shrink-0 place-items-center rounded-[9px] border border-white/10 bg-[#0e0e11] shadow-[inset_0_1px_0_rgb(255_255_255/0.08)]",
				className,
			)}
		>
			<svg
				viewBox="0 0 20 20"
				fill="none"
				stroke="#ff5800"
				strokeWidth="2"
				strokeLinecap="round"
				strokeLinejoin="round"
				className="size-[55%]"
			>
				<path d="M4 16 10 4l6 12M6.6 11h6.8" />
			</svg>
		</span>
	);
}

const AVATAR_TONES = [
	"bg-[#3b3f6b] text-[#c9ccff]",
	"bg-[#2d5248] text-[#b5ead9]",
	"bg-[#5a3a4a] text-[#f5c6da]",
	"bg-[#4a4632] text-[#efe3a8]",
	"bg-[#2f4a63] text-[#bfe0ff]",
	"bg-[#4d3a63] text-[#e2cbff]",
	"bg-[#3f4a3a] text-[#d3eccb]",
	"bg-[#5a4136] text-[#ffd5c2]",
];

export function Avatar({
	initials,
	index,
	className,
}: {
	initials: string;
	index: number;
	className?: string;
}) {
	return (
		<span
			aria-hidden="true"
			className={cn(
				"grid shrink-0 place-items-center rounded-full font-semibold shadow-[inset_0_1px_0_rgb(255_255_255/0.12)]",
				AVATAR_TONES[index % AVATAR_TONES.length],
				className,
			)}
		>
			{initials}
		</span>
	);
}
