"use client";

import { animate, stagger, type AnimationPlaybackControls } from "motion/react";
import { useEffect, useRef, useState, type ReactNode } from "react";

import { cn, usePlayback } from "@/components/landing/kit/client";

const EASE_OUT = [0.22, 1, 0.36, 1] as const;

const ITEMS = [
	{ label: "Pro plan", quantity: "1" },
	{ label: "API calls", quantity: "1,204" },
	{ label: "Seats", quantity: "8" },
];

type Tone = "neutral" | "destructive" | "warning" | "muted";
type IconName = "invoice" | "alert" | "clock" | "cancel" | "gift";

const OLDER = [
	{
		subject: "Payment failed",
		preview: "Update your payment method to keep Pro.",
		time: "2d",
		tone: "destructive",
		icon: "alert",
	},
	{
		subject: "Your trial ends in 3 days",
		preview: "Pick a plan to keep your workspace.",
		time: "5d",
		tone: "warning",
		icon: "clock",
	},
	{
		subject: "Subscription canceled",
		preview: "Your Team plan has been canceled.",
		time: "2w",
		tone: "muted",
		icon: "cancel",
	},
	{
		subject: "Invoice #1038 is due soon",
		preview: "A friendly reminder before the due date.",
		time: "3w",
		tone: "muted",
		icon: "invoice",
	},
	{
		subject: "Your benefits are ready",
		preview: "Downloads and access for Pro are unlocked.",
		time: "1mo",
		tone: "muted",
		icon: "gift",
	},
] as const satisfies readonly {
	subject: string;
	preview: string;
	time: string;
	tone: Tone;
	icon: IconName;
}[];

const TONES: Record<Tone, string> = {
	neutral: "bg-fd-muted text-fd-foreground",
	destructive:
		"bg-(--senly-color-destructive-subtle) text-(--senly-color-destructive-subtle-foreground)",
	warning:
		"bg-(--senly-color-warning-subtle) text-(--senly-color-warning-subtle-foreground)",
	muted: "bg-fd-muted text-fd-muted-foreground",
};

function Icon({ name }: { name: IconName }) {
	return (
		<svg
			aria-hidden="true"
			viewBox="0 0 24 24"
			className="size-4"
			fill="none"
			stroke="currentColor"
			strokeWidth="1.75"
			strokeLinecap="round"
			strokeLinejoin="round"
		>
			{name === "invoice" ? (
				<>
					<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
					<path d="M14 2v6h6M8 13h8M8 17h5" />
				</>
			) : name === "alert" ? (
				<>
					<circle cx="12" cy="12" r="9" />
					<path d="M12 7.5v5M12 16.25v.01" />
				</>
			) : name === "clock" ? (
				<>
					<circle cx="12" cy="12" r="9" />
					<path d="M12 7v5l3 2" />
				</>
			) : name === "gift" ? (
				<>
					<rect x="3.5" y="8" width="17" height="4" rx="1" />
					<path d="M5 12v8h14v-8M12 8v12M12 8S10.5 4 8 4.5 8 8 12 8M12 8s1.5-4 4-3.5S16 8 12 8" />
				</>
			) : (
				<>
					<circle cx="12" cy="12" r="9" />
					<path d="m15 9-6 6M9 9l6 6" />
				</>
			)}
		</svg>
	);
}

function AcmeMark({ className }: { className?: string }) {
	return (
		<svg
			aria-hidden="true"
			viewBox="0 0 24 24"
			className={cn("size-6 shrink-0", className)}
		>
			<rect width="24" height="24" rx="6" fill="#131316" />
			<path d="M12 6.5 17.5 17h-11z" fill="#fff" />
		</svg>
	);
}

function Row({
	subject,
	preview,
	time,
	tone,
	icon,
	selected,
}: {
	subject: string;
	preview: string;
	time: string;
	tone: Tone;
	icon: IconName;
	selected?: boolean;
}) {
	return (
		<div className="relative flex h-16 items-center gap-3 border-t border-fd-border px-4">
			{selected ? (
				<span
					aria-hidden="true"
					data-selection=""
					className="absolute inset-0 bg-brand/[0.08] shadow-[inset_2px_0_0_var(--color-brand)]"
				/>
			) : null}
			<span
				className={cn(
					"relative flex size-8 shrink-0 items-center justify-center rounded-lg",
					TONES[tone],
				)}
			>
				<Icon name={icon} />
			</span>
			<div className="relative min-w-0 flex-1">
				<div className="flex items-baseline justify-between gap-3">
					<p className="truncate text-sm font-medium text-fd-foreground">
						{subject}
					</p>
					<span className="shrink-0 text-xs text-fd-muted-foreground tabular-nums">
						{time}
					</span>
				</div>
				<p className="truncate text-[13px] text-fd-muted-foreground">
					Acme · {preview}
				</p>
			</div>
		</div>
	);
}

const BAR = "block rounded-full bg-black/[0.07]";

function Block({
	children,
	className,
	innerClassName,
	skeleton,
}: {
	children: ReactNode;
	className?: string;
	innerClassName?: string;
	skeleton: ReactNode;
}) {
	return (
		<div className={cn("relative", className)}>
			<span
				aria-hidden="true"
				data-skeleton=""
				className="pointer-events-none absolute inset-0 flex flex-col justify-center gap-2 opacity-0"
			>
				{skeleton}
			</span>
			<div data-block="" className={innerClassName}>
				{children}
			</div>
		</div>
	);
}

export function EmailsStage({ provider }: { provider: string }) {
	const rootRef = useRef<HTMLDivElement>(null);
	const paneRef = useRef<HTMLDivElement>(null);
	const cardRef = useRef<HTMLDivElement>(null);
	const newRowRef = useRef<HTMLLIElement>(null);
	const { active, reduced } = usePlayback(rootRef);
	const [started, setStarted] = useState(false);
	const activeRef = useRef(active);
	const running = useRef(new Set<AnimationPlaybackControls>());

	useEffect(() => {
		activeRef.current = active;
		if (active) setStarted(true);
		for (const controls of running.current) {
			if (active) controls.play();
			else controls.pause();
		}
	}, [active]);

	useEffect(() => {
		const root = rootRef.current;
		const pane = paneRef.current;
		const card = cardRef.current;
		const newRow = newRowRef.current;
		if (!started || reduced || !root || !pane || !card || !newRow) return;
		const live = running.current;
		const olderRows = root.querySelectorAll<HTMLElement>("[data-older-row]");
		const selection = newRow.querySelector<HTMLElement>("[data-selection]");
		const header = pane.querySelector<HTMLElement>("[data-pane-header]");
		if (!selection || !header) return;
		const blocks = card.querySelectorAll<HTMLElement>("[data-block]");
		const skeletons = card.querySelectorAll<HTMLElement>("[data-skeleton]");
		const touched: HTMLElement[] = [
			newRow,
			selection,
			header,
			...olderRows,
			...blocks,
			...skeletons,
		];
		let cancelled = false;

		async function play(...list: AnimationPlaybackControls[]) {
			for (const controls of list) {
				live.add(controls);
				if (!activeRef.current) controls.pause();
			}
			await Promise.all(list.map((controls) => controls.finished));
			for (const controls of list) live.delete(controls);
			if (cancelled) throw new Error("cancelled");
		}

		const hold = (seconds: number) =>
			play(animate(0, 1, { duration: seconds }));

		async function clear() {
			if (!newRow || !selection || !header) return;
			await play(
				animate(blocks, { opacity: 0 }, { duration: 0.2 }),
				animate(skeletons, { opacity: 1 }, { duration: 0.2 }),
				animate([header, selection, newRow], { opacity: 0 }, { duration: 0.2 }),
				animate(
					olderRows,
					{ y: "-100%" },
					{ duration: 0.35, delay: 0.05, ease: EASE_OUT },
				),
			);
		}

		async function arrive() {
			if (!newRow || !selection || !header) return;
			await play(
				animate(
					olderRows,
					{ y: ["-100%", "0%"] },
					{ duration: 0.4, ease: EASE_OUT },
				),
				animate(
					newRow,
					{ opacity: [0, 1], scale: [0.97, 1] },
					{ duration: 0.3, delay: 0.15, ease: EASE_OUT },
				),
				animate(selection, { opacity: [0, 1] }, { duration: 0.2, delay: 0.3 }),
				animate(header, { opacity: [0, 1] }, { duration: 0.25, delay: 0.35 }),
				animate(
					blocks,
					{ opacity: [0, 1], y: [6, 0] },
					{
						duration: 0.35,
						delay: stagger(0.09, { startDelay: 0.4 }),
						ease: EASE_OUT,
					},
				),
				animate(
					skeletons,
					{ opacity: [1, 0] },
					{ duration: 0.25, delay: stagger(0.09, { startDelay: 0.45 }) },
				),
			);
		}

		void (async () => {
			try {
				await hold(0.15);
				for (;;) {
					await clear();
					await hold(0.35);
					await arrive();
					await hold(2.8);
				}
			} catch {}
		})();

		return () => {
			cancelled = true;
			for (const controls of live) controls.stop();
			live.clear();
			for (const element of touched) {
				element.style.opacity = "";
				element.style.transform = "";
			}
		};
	}, [started, reduced]);

	return (
		<div
			ref={rootRef}
			className="grid md:min-h-[30rem] md:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]"
		>
			<div className="flex min-w-0 flex-col border-b border-fd-border md:border-r md:border-b-0">
				<div className="flex h-11 shrink-0 items-center justify-between px-4">
					<span className="text-sm font-medium text-fd-foreground">Inbox</span>
				</div>
				<ul className="relative h-64 overflow-hidden md:h-auto md:flex-1">
					<li ref={newRowRef}>
						<Row
							subject="Your invoice is ready"
							preview="Invoice #1042 · 3 items"
							time="now"
							tone="neutral"
							icon="invoice"
							selected
						/>
					</li>
					{OLDER.map((row) => (
						<li key={row.subject} data-older-row="" className="bg-fd-card">
							<Row {...row} />
						</li>
					))}
				</ul>
			</div>
			<div
				ref={paneRef}
				className="relative isolate flex min-w-0 flex-col overflow-hidden bg-fd-background/50"
			>
				<div
					aria-hidden="true"
					className="absolute inset-0 -z-10 bg-[radial-gradient(currentColor_1px,transparent_1px)] bg-size-[18px_18px] text-fd-foreground/[0.08] mask-[radial-gradient(ellipse_at_center,black_30%,transparent_85%)]"
				/>
				<div
					aria-hidden="true"
					className="absolute top-2/3 left-1/2 -z-10 h-64 w-[28rem] max-w-full -translate-x-1/2 -translate-y-1/2 rounded-full bg-brand/[0.1] blur-3xl"
				/>
				<div
					data-pane-header=""
					className="hidden items-center gap-3 border-b border-fd-border px-4 py-3 sm:px-6 md:flex"
				>
					<AcmeMark className="size-8 rounded-lg ring-1 ring-fd-foreground/15" />
					<div className="min-w-0 flex-1">
						<p className="truncate text-sm font-medium text-fd-foreground">
							Your invoice is ready
						</p>
						<p className="truncate text-xs text-fd-muted-foreground">
							Acme · to you@example.com
						</p>
					</div>
					<span className="shrink-0 text-xs text-fd-muted-foreground">now</span>
				</div>
				<div className="flex flex-1 items-center justify-center px-4 py-6 sm:px-8 sm:py-8">
					<div
						ref={cardRef}
						className="w-full max-w-[24rem] rounded-xl bg-white p-6 text-[#131316] shadow-[0_32px_64px_-24px_rgb(0_0_0/0.6),0_0_0_1px_rgb(0_0_0/0.06)]"
					>
						<Block
							innerClassName="flex items-center justify-between gap-3"
							skeleton={
								<span className="flex items-center justify-between">
									<span className={cn(BAR, "h-6 w-20 rounded-md")} />
									<span className={cn(BAR, "h-2.5 w-16")} />
								</span>
							}
						>
							<span className="flex items-center gap-2 text-sm font-semibold">
								<AcmeMark />
								Acme
							</span>
							<span className="truncate text-xs text-[#5f5f6f]">
								via {provider}
							</span>
						</Block>
						<Block
							className="mt-6"
							skeleton={
								<>
									<span className={cn(BAR, "h-4 w-3/4")} />
									<span className={cn(BAR, "h-3 w-1/3")} />
								</>
							}
						>
							<p className="font-display text-xl font-semibold tracking-tight text-balance">
								Your invoice is ready
							</p>
							<p className="mt-1 text-sm text-[#5f5f6f] tabular-nums">
								Invoice #1042
							</p>
						</Block>
						<div className="mt-5 border-t border-black/[0.08]">
							{ITEMS.map((item) => (
								<Block
									key={item.label}
									className="border-b border-black/[0.08]"
									innerClassName="flex items-center justify-between gap-3 py-2.5 text-sm"
									skeleton={
										<span className="flex items-center justify-between">
											<span className={cn(BAR, "h-3 w-24")} />
											<span className={cn(BAR, "h-3 w-10")} />
										</span>
									}
								>
									<span>{item.label}</span>
									<span className="text-[#5f5f6f] tabular-nums">
										× {item.quantity}
									</span>
								</Block>
							))}
						</div>
						<Block
							className="mt-5"
							skeleton={<span className={cn(BAR, "h-10 w-full rounded-lg")} />}
						>
							<span className="flex h-10 items-center justify-center rounded-lg bg-[#131316] text-sm font-medium text-white">
								View invoice
							</span>
						</Block>
					</div>
				</div>
			</div>
		</div>
	);
}
