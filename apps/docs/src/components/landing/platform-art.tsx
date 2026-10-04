import { cn } from "./kit/cn";

/** A raised fragment of product UI: neutral shadow only, no colour. */
const raised =
	"border border-fd-border bg-fd-card shadow-[0_1px_2px_rgb(0_0_0/0.04),0_8px_24px_-12px_rgb(0_0_0/0.16)] dark:bg-fd-muted dark:shadow-[0_1px_2px_rgb(0_0_0/0.4),0_8px_24px_-12px_rgb(0_0_0/0.6)]";

const fadeEnds =
	"[mask-image:linear-gradient(to_bottom,transparent,black_24%,black_76%,transparent)]";

const fadeBottom =
	"[mask-image:linear-gradient(to_bottom,black_55%,transparent_96%)]";

const hoverMotion =
	"motion-safe:transition-transform motion-safe:duration-500 motion-safe:ease-out";

function CheckIcon({ className }: { className?: string }) {
	return (
		<svg
			viewBox="0 0 16 16"
			className={cn("size-3.5 shrink-0", className)}
			fill="none"
			stroke="currentColor"
			strokeWidth="1.5"
			strokeLinecap="round"
			strokeLinejoin="round"
		>
			<circle cx="8" cy="8" r="6.25" />
			<path d="m5.5 8.2 1.7 1.7 3.3-3.6" />
		</svg>
	);
}

function ReplayIcon({ className }: { className?: string }) {
	return (
		<svg
			viewBox="0 0 16 16"
			className={cn("size-3.5 shrink-0", className)}
			fill="none"
			stroke="currentColor"
			strokeWidth="1.5"
			strokeLinecap="round"
			strokeLinejoin="round"
		>
			<path d="M3 8a5 5 0 1 0 1.5-3.55" />
			<path d="M3 2.5v2.75h2.75" />
		</svg>
	);
}

function EnvelopeIcon({ className }: { className?: string }) {
	return (
		<svg
			viewBox="0 0 16 16"
			className={cn("size-3.5 shrink-0", className)}
			fill="none"
			stroke="currentColor"
			strokeWidth="1.25"
			strokeLinejoin="round"
		>
			<rect x="2" y="3.5" width="12" height="9" rx="1.5" />
			<path d="m2.5 4.5 5.5 4 5.5-4" />
		</svg>
	);
}

const deliveries = [
	"invoice.upcoming",
	"invoice.created",
	"invoice.finalized",
	"payment_intent.succeeded",
	"invoice.paid",
	"subscription.updated",
	"subscription.trial_ending",
];

const replayed = "payment_intent.succeeded";

export function WebhookArt() {
	return (
		<div className="flex w-full flex-1 items-center justify-center px-7 py-8 lg:px-8">
			<div className={cn("flex w-full max-w-sm flex-col gap-2.5", fadeEnds)}>
				{deliveries.map((event) =>
					event === replayed ? (
						<div
							key={event}
							className={cn(
								raised,
								"flex w-full max-w-sm items-center gap-3 rounded-xl px-4 py-3.5",
							)}
						>
							<CheckIcon className="text-[var(--senly-color-success-subtle-foreground)]" />
							<span className="min-w-0 flex-1 truncate font-mono text-xs text-fd-foreground">
								{event}
							</span>
							<span className="hidden font-mono text-[11px] text-fd-muted-foreground sm:block">
								200
							</span>
							<span className="inline-flex items-center gap-1 rounded-md border border-fd-border px-2 py-1 text-[11px] font-medium text-brand-text">
								<ReplayIcon
									className={cn(
										hoverMotion,
										"size-3 motion-safe:group-hover:-rotate-180",
									)}
								/>
								Replay
							</span>
						</div>
					) : (
						<div
							key={event}
							className="flex w-full max-w-sm items-center gap-3 rounded-xl border border-fd-border px-4 py-3 text-fd-muted-foreground"
						>
							<CheckIcon />
							<span className="min-w-0 flex-1 truncate font-mono text-xs">
								{event}
							</span>
							<span className="font-mono text-[11px]">200</span>
						</div>
					),
				)}
			</div>
		</div>
	);
}

const unlocks = [
	{ label: "Features", left: "left-[16.4%]" },
	{ label: "Credits", left: "left-1/2" },
	{ label: "License key", left: "left-[83.6%]" },
];

export function EntitlementArt() {
	return (
		<div className="flex w-full flex-1 items-center justify-center px-7 pt-8 lg:px-8">
			<div className="relative aspect-[280/136] w-full max-w-[18rem]">
				<svg
					viewBox="0 0 280 136"
					className="absolute inset-0 size-full text-fd-foreground/15"
					fill="none"
					stroke="currentColor"
				>
					<path d="M140 30V96M140 54H58Q46 54 46 66V96M140 54H222Q234 54 234 66V96" />
				</svg>
				<span
					className={cn(
						raised,
						"absolute top-0 left-1/2 inline-flex -translate-x-1/2 items-center gap-1.5 rounded-full px-3 py-1.5 text-[11px] font-medium whitespace-nowrap text-fd-foreground",
					)}
				>
					<CheckIcon className="size-3 text-[var(--senly-color-success-subtle-foreground)]" />
					Payment cleared
				</span>
				{unlocks.map((unlock) => (
					<span
						key={unlock.label}
						className={cn(
							"absolute top-[70.6%] -translate-x-1/2 rounded-lg border border-fd-border bg-fd-card px-2.5 py-1 text-[11px] whitespace-nowrap text-fd-muted-foreground dark:bg-fd-muted",
							unlock.left,
						)}
					>
						{unlock.label}
					</span>
				))}
			</div>
		</div>
	);
}

export function DiscountArt() {
	return (
		<div className="flex w-full flex-1 flex-col items-center justify-center gap-3 px-7 pt-8 lg:px-8">
			<div
				className={cn(
					hoverMotion,
					"relative h-24 w-60 text-fd-foreground motion-safe:group-hover:-rotate-2",
				)}
			>
				<svg
					viewBox="0 0 240 96"
					className="absolute inset-0 size-full drop-shadow-[0_1px_2px_rgb(0_0_0/0.06)]"
					fill="none"
				>
					<path
						d="M12.5 .5H227.5A12 12 0 0 1 239.5 12.5V38A10 10 0 0 0 239.5 58V83.5A12 12 0 0 1 227.5 95.5H12.5A12 12 0 0 1 .5 83.5V58A10 10 0 0 0 .5 38V12.5A12 12 0 0 1 12.5 .5Z"
						className="fill-fd-card dark:fill-fd-muted"
						stroke="currentColor"
						strokeOpacity="0.14"
					/>
					<path
						d="M172 8V88"
						stroke="currentColor"
						strokeOpacity="0.16"
						strokeDasharray="3 3"
					/>
				</svg>
				<div className="absolute inset-y-0 left-0 flex w-[172px] flex-col justify-center gap-1 pl-6">
					<span className="font-display text-2xl font-semibold tracking-tight">
						20% off
					</span>
					<span className="text-[11px] text-fd-muted-foreground">
						or a fixed amount
					</span>
				</div>
				<span className="absolute inset-y-0 right-0 flex w-[68px] items-center justify-center font-mono text-[10px] text-fd-muted-foreground">
					LAUNCH20
				</span>
			</div>
			<span className="inline-flex items-center gap-1.5 rounded-full border border-fd-border px-2.5 py-1 text-[11px] text-fd-muted-foreground">
				<CheckIcon className="size-3" />
				Refund issued
			</span>
		</div>
	);
}

const earlierEmails = [
	{ subject: "Reminder: Invoice #1042 is due soon", failed: false },
	{ subject: "Invoice #1042 ready", failed: false },
	{ subject: "Payment failed, action required", failed: true },
	{ subject: "Your trial is ending soon", failed: false },
];

export function EmailArt() {
	return (
		<div
			className={cn(
				"flex w-full flex-1 flex-col items-center gap-2.5 px-7 pt-2 lg:px-8",
				fadeBottom,
			)}
		>
			<div className={cn(raised, "w-full max-w-sm rounded-xl")}>
				<div className="flex flex-col gap-1 border-b border-fd-border px-5 py-4">
					<span className="text-[11px] text-fd-muted-foreground">
						billing@acme.com
					</span>
					<span className="text-sm font-medium text-fd-foreground">
						Invoice #1042 is due today
					</span>
				</div>
				<div className="flex flex-col gap-4 px-5 py-5">
					<span className="text-xs text-fd-muted-foreground">
						Invoice #1042 is due today.
					</span>
					<span className="flex items-center justify-between">
						<span className="text-xs text-fd-muted-foreground">Amount due</span>
						<span className="text-sm font-semibold text-fd-foreground tabular-nums">
							KES 2,500
						</span>
					</span>
					<span className="flex h-8 w-fit items-center rounded-lg bg-fd-foreground px-4 text-xs font-medium text-fd-background">
						Pay invoice
					</span>
				</div>
			</div>
			{earlierEmails.map(({ subject, failed }) => (
				<div
					key={subject}
					className="flex w-full max-w-sm items-center gap-3 rounded-xl border border-fd-border px-4 py-3 text-fd-muted-foreground"
				>
					<EnvelopeIcon
						className={cn(
							failed &&
								"text-[var(--senly-color-destructive-subtle-foreground)]",
						)}
					/>
					<span className="min-w-0 truncate text-xs">{subject}</span>
				</div>
			))}
		</div>
	);
}

const columns = [
	{ name: "id", type: "text", key: true },
	{ name: "email", type: "text" },
	{ name: "plan_id", type: "text" },
	{ name: "created_at", type: "timestamp" },
];

export function SchemaArt() {
	return (
		<div className="flex w-full flex-1 items-start justify-center px-7 pt-2 lg:px-8">
			<div
				className={cn(
					raised,
					"h-fit w-full max-w-xs rounded-xl [mask-image:linear-gradient(to_bottom,black_45%,transparent)]",
				)}
			>
				<div className="flex items-center justify-between gap-3 border-b border-fd-border py-2 pr-2 pl-4">
					<span className="font-mono text-xs font-medium text-fd-foreground">
						customers
					</span>
					<span className="flex rounded-lg border border-fd-border p-0.5 text-[10px]">
						<span className="rounded-md bg-fd-foreground/[0.06] px-2 py-0.5 text-fd-foreground">
							Postgres
						</span>
						<span className="px-2 py-0.5 text-fd-muted-foreground">MySQL</span>
					</span>
				</div>
				<ul className="flex flex-col gap-2.5 px-4 py-3.5">
					{columns.map((column) => (
						<li
							key={column.name}
							className="flex items-center justify-between gap-3 font-mono text-[11px]"
						>
							<span className="flex items-center gap-2 text-fd-foreground">
								<span
									className={cn(
										"size-1.5 rounded-full",
										column.key ? "bg-brand" : "bg-fd-foreground/15",
									)}
								/>
								{column.name}
							</span>
							<span className="text-fd-muted-foreground">{column.type}</span>
						</li>
					))}
				</ul>
			</div>
		</div>
	);
}

const schedule = [
	{ label: "Invoice #1042 finalised", note: "KES 2,500", state: "done" },
	{ label: "Due soon", note: "Reminder sent", state: "done" },
	{ label: "Due today", note: "Reminder sent", state: "current" },
	{ label: "Overdue", note: "If unpaid", state: "next" },
] as const;

export function InvoiceArt() {
	return (
		<div className="flex w-full flex-1 items-center justify-center px-7 py-8 lg:px-8">
			<ol className="relative flex w-full max-w-xs flex-col gap-7 [mask-image:linear-gradient(to_bottom,black_75%,transparent)]">
				<span className="absolute inset-y-5 left-[1.3125rem] w-px bg-fd-foreground/15" />
				{schedule.map((step) => {
					const current = step.state === "current";
					return (
						<li
							key={step.label}
							className={cn(
								"relative flex items-center gap-3 rounded-xl px-4",
								current ? cn(raised, "py-4") : "py-3",
							)}
						>
							<span
								className={cn(
									"size-2.5 shrink-0 rounded-full",
									step.state === "done" &&
										"bg-[var(--senly-color-success-subtle-foreground)]",
									current && "border-2 border-brand bg-fd-card",
									step.state === "next" &&
										"border border-[var(--senly-color-destructive-subtle-foreground)] bg-fd-card",
								)}
							/>
							<span
								className={cn(
									"min-w-0 flex-1 truncate text-sm",
									current
										? "font-medium text-fd-foreground"
										: "text-fd-muted-foreground",
								)}
							>
								{step.label}
							</span>
							<span className="flex shrink-0 items-center gap-1.5 text-xs text-fd-muted-foreground">
								{current ? <EnvelopeIcon className="size-3" /> : null}
								{step.note}
							</span>
						</li>
					);
				})}
			</ol>
		</div>
	);
}

function ApprovedOrder({ agent }: { agent: string }) {
	return (
		<div className="flex w-full max-w-sm items-center justify-between gap-3 rounded-xl border border-fd-border px-4 py-3 text-[11px] text-fd-muted-foreground">
			<span className="flex min-w-0 items-center gap-2">
				<span className="rounded border border-fd-border px-1.5 font-mono text-[10px] leading-4">
					agent
				</span>
				<span className="truncate">{agent}</span>
			</span>
			<span className="flex shrink-0 items-center gap-1">
				<CheckIcon className="size-3 text-[var(--senly-color-success-subtle-foreground)]" />
				Approved
			</span>
		</div>
	);
}

export function AgentArt() {
	return (
		<div className="flex w-full flex-1 items-center justify-center px-7 py-8 lg:px-8">
			<div className={cn("flex w-full max-w-sm flex-col gap-2.5", fadeEnds)}>
				<ApprovedOrder agent="Support assistant" />
				<div
					className={cn(
						raised,
						"flex w-full max-w-sm flex-col gap-4 rounded-xl p-4",
					)}
				>
					<div className="flex items-center justify-between gap-3">
						<span className="flex min-w-0 items-center gap-2">
							<span className="rounded border border-fd-border px-1.5 font-mono text-[10px] leading-4 text-fd-muted-foreground">
								agent
							</span>
							<span className="truncate text-xs font-medium text-fd-foreground">
								Research assistant
							</span>
						</span>
						<span className="shrink-0 text-[11px] text-fd-muted-foreground">
							Needs approval
						</span>
					</div>
					<div className="flex flex-col gap-1.5">
						<span className="text-[11px] text-fd-muted-foreground">
							Wants to buy
						</span>
						<span className="flex items-baseline justify-between gap-3">
							<span className="text-sm font-medium text-fd-foreground">
								API credits, 1 pack
							</span>
							<span className="shrink-0 text-sm font-semibold text-fd-foreground tabular-nums">
								KES 500
							</span>
						</span>
						<span className="flex items-center gap-1.5 text-[11px] text-fd-muted-foreground">
							<CheckIcon className="size-3 text-[var(--senly-color-success-subtle-foreground)]" />
							Within spending limit
						</span>
					</div>
					<div className="flex flex-col gap-2">
						<div className="flex items-center justify-between gap-3 text-[11px] text-fd-muted-foreground">
							<span>Approvals</span>
							<span className="font-mono">1 of 2</span>
						</div>
						<span className="grid grid-cols-2 gap-1">
							<span className="h-1.5 rounded-full bg-brand" />
							<span className="h-1.5 rounded-full bg-fd-foreground/10" />
						</span>
					</div>
					<div className="grid grid-cols-2 gap-2">
						<span className="flex h-8 items-center justify-center rounded-lg border border-fd-border text-xs font-medium text-fd-foreground">
							Decline
						</span>
						<span className="flex h-8 items-center justify-center rounded-lg bg-fd-foreground text-xs font-medium text-fd-background">
							Approve
						</span>
					</div>
				</div>
				<ApprovedOrder agent="Docs assistant" />
			</div>
		</div>
	);
}
