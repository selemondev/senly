"use client";

import { motion } from "motion/react";
import type { RefObject } from "react";

import { cn } from "@/components/landing/kit/client";

import { CheckIcon, LogoMark } from "./icons";
import { EASE } from "./use-steps";

const NAV = ["Product", "Pricing", "Integrations", "Blog"];

const STARTER = [
	"Up to 3 projects",
	"Basic analytics",
	"Email support",
	"Daily backups",
	"Shared workspaces",
];

const PRO = [
	"Everything in Starter",
	"Unlimited projects",
	"Priority support",
	"Advanced analytics",
	"Admin controls",
];

function PlanCard({
	name,
	features,
	price,
	buttonRef,
	pressed = false,
	animate,
	className,
}: {
	name: string;
	features: string[];
	price: string;
	buttonRef?: RefObject<HTMLSpanElement | null>;
	pressed?: boolean;
	animate: boolean;
	className?: string;
}) {
	return (
		<div
			className={cn(
				"flex flex-col overflow-hidden rounded-xl bg-fd-card text-left shadow-[var(--senly-shadow-floating)]",
				className,
			)}
		>
			<div className="flex flex-col gap-2 bg-fd-muted/50 p-4">
				<p className="text-[12px] leading-4 font-semibold text-fd-foreground">
					{name}
				</p>
				<div className="flex items-baseline gap-1.5">
					<span className="text-[18px] leading-6 font-semibold tracking-tight text-fd-foreground tabular-nums">
						{price}
					</span>
					<span className="text-[11px] text-fd-muted-foreground">/ month</span>
				</div>
				<div className="flex items-center gap-2">
					<span className="relative h-3.5 w-6 rounded-full bg-fd-foreground/10">
						<span className="absolute top-0.5 left-0.5 size-2.5 rounded-full bg-fd-card shadow-[var(--senly-shadow-raised)]" />
					</span>
					<span className="text-[11px] text-fd-muted-foreground">
						Billed annually
					</span>
				</div>
				<motion.span
					ref={buttonRef}
					className="mt-2 grid h-8 place-items-center rounded-md bg-fd-foreground text-[12px] font-medium text-fd-background shadow-[var(--senly-shadow-raised)]"
					initial={false}
					animate={{ scale: pressed ? [1, 0.95, 1] : 1 }}
					transition={{ duration: animate ? 0.35 : 0, ease: EASE }}
				>
					Get started
				</motion.span>
			</div>
			<ul className="flex flex-col gap-2.5 border-t border-fd-border p-4">
				{features.map((feature) => (
					<li
						key={feature}
						className="flex items-center gap-2 text-[12px] leading-4 text-fd-foreground"
					>
						<CheckIcon className="text-fd-muted-foreground" />
						{feature}
					</li>
				))}
			</ul>
		</div>
	);
}

/** Acme's pricing page inside the browser window; below a 32rem container only the Pro plan shows. */
export function PricingPage({
	proButtonRef,
	pressed,
	animate,
}: {
	proButtonRef: RefObject<HTMLSpanElement | null>;
	pressed: boolean;
	animate: boolean;
}) {
	return (
		<div className="flex h-full flex-col">
			<div className="flex h-12 shrink-0 items-center gap-5 px-5 text-[12px] text-fd-muted-foreground">
				<LogoMark />
				{NAV.map((link, index) => (
					<span key={link} className={cn(index > 1 && "hidden @md:inline")}>
						{link}
					</span>
				))}
				<span className="ml-auto hidden font-medium text-fd-foreground @sm:inline">
					Sign in
				</span>
			</div>
			<div className="px-5 pt-7 text-center">
				<p className="text-[18px] leading-6 font-semibold tracking-tight text-fd-foreground @lg:text-[22px] @lg:leading-7">
					Simple pricing for every team
				</p>
				<p className="mt-1.5 text-[12px] text-fd-muted-foreground @lg:text-[13px]">
					Try any plan free for 14 days. Cancel anytime.
				</p>
			</div>
			<div className="mx-auto mt-7 grid w-full max-w-[34rem] gap-5 px-5 @lg:grid-cols-2">
				<PlanCard
					name="Starter"
					features={STARTER}
					price="KES 1,000"
					animate={animate}
					className="hidden @lg:flex"
				/>
				<PlanCard
					name="Pro"
					features={PRO}
					price="KES 2,500"
					buttonRef={proButtonRef}
					pressed={pressed}
					animate={animate}
					className="mx-auto w-full max-w-[16rem] @lg:max-w-none"
				/>
			</div>
		</div>
	);
}
