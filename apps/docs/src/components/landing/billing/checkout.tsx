"use client";

import { AnimatePresence, motion } from "motion/react";
import type { ReactNode, RefObject } from "react";

import { cn } from "@/components/landing/kit/client";

import { CheckIcon, CloseIcon, CopyIcon, PhoneIcon, Spinner } from "./icons";
import { EASE } from "./use-steps";

export type CheckoutPhase = "form" | "waiting" | "paid";

const PRIMARY =
	"grid h-8 place-items-center rounded-md bg-fd-foreground text-[12px] font-medium text-fd-background shadow-[var(--senly-shadow-raised)]";

function Row({ label, children }: { label: string; children: ReactNode }) {
	return (
		<div className="flex items-center justify-between gap-3">
			<span className="text-fd-muted-foreground">{label}</span>
			<span className="flex min-w-0 items-center gap-1.5 font-medium text-fd-foreground">
				{children}
			</span>
		</div>
	);
}

function PaymentForm({
	waiting,
	payButtonRef,
	animate,
}: {
	waiting: boolean;
	payButtonRef: RefObject<HTMLSpanElement | null>;
	animate: boolean;
}) {
	return (
		<div className="flex flex-1 flex-col gap-4 p-4">
			<div>
				<p className="text-[15px] leading-5 font-semibold text-fd-foreground">
					Pro
				</p>
				<p className="text-[11px] text-fd-muted-foreground">Billed monthly</p>
			</div>
			<div className="flex flex-col gap-2 border-y border-fd-border py-3 text-[11px]">
				<Row label="Pro plan × 1">
					<span className="tabular-nums">KES 2,500</span>
				</Row>
				<Row label="Due today">
					<span className="font-semibold tabular-nums">KES 2,500</span>
				</Row>
			</div>
			<div className="flex flex-col gap-1.5">
				<p className="text-[11px] font-medium text-fd-foreground">
					Phone number
				</p>
				<div className="flex h-8 items-center rounded-md bg-fd-background px-2.5 text-[12px] shadow-[0_0_0_1px_var(--senly-color-input)]">
					{waiting ? (
						<span className="tracking-[0.2em] text-fd-foreground">
							••••••••••
						</span>
					) : (
						<span className="text-fd-muted-foreground">
							Enter your phone number
						</span>
					)}
				</div>
			</div>
			<motion.span
				ref={payButtonRef}
				className={PRIMARY}
				initial={false}
				animate={{ scale: waiting ? [1, 0.96, 1] : 1 }}
				transition={{ duration: animate ? 0.35 : 0, ease: EASE }}
			>
				<span className="inline-flex items-center gap-1.5">
					{waiting ? <Spinner /> : null}
					{waiting ? "Waiting for approval" : "Pay now"}
				</span>
			</motion.span>
			<p className="mt-auto text-center text-[11px] text-fd-muted-foreground">
				Powered by{" "}
				<span className="font-semibold text-fd-foreground">Senly</span>
			</p>
		</div>
	);
}

function PaymentSuccess({ animate }: { animate: boolean }) {
	return (
		<div className="flex flex-1 flex-col">
			<div className="flex flex-1 flex-col items-center justify-center gap-1 px-4 text-center">
				<div className="relative grid size-36 place-items-center">
					<div className="absolute inset-0 grid place-items-center [mask-image:radial-gradient(closest-side,#000_45%,transparent)]">
						{[64, 104, 144].map((size) => (
							<span
								key={size}
								className="absolute rounded-full border border-fd-border"
								style={{ width: size, height: size }}
							/>
						))}
					</div>
					<motion.span
						className="relative grid size-11 place-items-center rounded-full bg-[var(--senly-color-success-subtle)] text-[var(--senly-color-success-subtle-foreground)]"
						role="img"
						aria-label="Paid"
						initial={animate ? { scale: 0.6, opacity: 0 } : false}
						animate={{ scale: 1, opacity: 1 }}
						transition={
							animate
								? { type: "spring", stiffness: 420, damping: 26, delay: 0.1 }
								: { duration: 0 }
						}
					>
						<CheckIcon className="size-4" />
					</motion.span>
				</div>
				<p className="-mt-4 text-[13px] font-semibold text-fd-foreground">
					Payment was successful!
				</p>
				<p className="text-[11px] text-fd-muted-foreground">
					Your new subscription is all set.
				</p>
			</div>
			<div className="flex flex-col gap-2 border-t border-fd-border p-4 text-[11px]">
				<Row label="Plan">Pro</Row>
				<Row label="Billing">Monthly</Row>
				<Row label="Amount paid">
					<span className="tabular-nums">KES 2,500</span>
				</Row>
				<Row label="Payment method">
					<PhoneIcon />
					Mobile money
				</Row>
				<Row label="Payment ID">
					<span className="truncate font-mono">pi_4005…4b52</span>
					<span className="text-fd-muted-foreground">
						<CopyIcon />
					</span>
				</Row>
				<span className={cn("mt-2", PRIMARY)}>Go to app</span>
			</div>
		</div>
	);
}

/** Checkout drawer that slides in from the window's right edge over the dimmed pricing page. */
export function CheckoutDrawer({
	phase,
	payButtonRef,
	animate,
}: {
	phase: CheckoutPhase;
	payButtonRef: RefObject<HTMLSpanElement | null>;
	animate: boolean;
}) {
	const paid = phase === "paid";
	return (
		<motion.div
			className="absolute top-2 right-2 bottom-2 flex w-[min(18.5rem,calc(100%-1rem))] flex-col overflow-hidden rounded-xl bg-fd-card text-left shadow-[var(--senly-shadow-modal)]"
			initial={animate ? { x: "110%" } : false}
			animate={{ x: 0 }}
			exit={animate ? { x: "110%" } : { opacity: 0 }}
			transition={{ duration: animate ? 0.45 : 0, ease: EASE }}
		>
			<div className="flex h-11 shrink-0 items-center justify-between border-b border-fd-border bg-fd-muted/50 px-4">
				<p className="text-[13px] font-semibold text-fd-foreground">Checkout</p>
				<span className="text-fd-muted-foreground">
					<CloseIcon />
				</span>
			</div>
			<div className="relative flex-1">
				<AnimatePresence initial={false}>
					<motion.div
						key={paid ? "paid" : "form"}
						className="absolute inset-0 flex flex-col"
						initial={animate ? { opacity: 0 } : false}
						animate={{ opacity: 1 }}
						exit={{ opacity: 0 }}
						transition={{ duration: animate ? 0.25 : 0 }}
					>
						{paid ? (
							<PaymentSuccess animate={animate} />
						) : (
							<PaymentForm
								waiting={phase === "waiting"}
								payButtonRef={payButtonRef}
								animate={animate}
							/>
						)}
					</motion.div>
				</AnimatePresence>
			</div>
		</motion.div>
	);
}
