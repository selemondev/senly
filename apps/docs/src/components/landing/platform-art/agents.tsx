import { cn } from "../kit/cn";
import { CheckIcon, fadeEnds, raised } from "./shared";

import "./agents.css";

function ApprovedOrder({
	agent,
	className,
	animated,
}: {
	agent: string;
	className?: string;
	animated?: boolean;
}) {
	return (
		<div
			data-pf-anim={animated ? "" : undefined}
			className={cn(
				"flex w-full max-w-sm items-center justify-between gap-3 rounded-xl border border-fd-border px-4 py-3 text-[11px] text-fd-muted-foreground",
				className,
			)}
		>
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

/** Two stacked texts; the second replaces the first while the request card is hidden. */
function Swap({
	from,
	to,
	className,
	itemClassName,
}: {
	from: string;
	to: string;
	className: string;
	itemClassName?: string;
}) {
	return (
		<span className={cn("grid", className)}>
			<span
				data-pf-anim=""
				className={cn(
					"pf-agents__swap-out col-start-1 row-start-1",
					itemClassName,
				)}
			>
				{from}
			</span>
			<span
				data-pf-anim=""
				className={cn(
					"pf-agents__swap-in col-start-1 row-start-1",
					itemClassName,
				)}
			>
				{to}
			</span>
		</span>
	);
}

export function AgentArt() {
	return (
		<div className="flex w-full flex-1 items-center justify-center px-7 py-8 lg:px-8">
			<div className={cn("flex w-full max-w-sm flex-col gap-2.5", fadeEnds)}>
				<ApprovedOrder
					agent="Support assistant"
					className="pf-agents__support"
					animated
				/>
				<div className="grid w-full max-w-sm">
					<div
						data-pf-anim=""
						className={cn(
							raised,
							"pf-agents__request col-start-1 row-start-1 flex w-full max-w-sm flex-col gap-4 rounded-xl p-4",
						)}
					>
						<div className="flex items-center justify-between gap-3">
							<span className="flex min-w-0 items-center gap-2">
								<span className="rounded border border-fd-border px-1.5 font-mono text-[10px] leading-4 text-fd-muted-foreground">
									agent
								</span>
								<Swap
									from="Research assistant"
									to="Support assistant"
									className="min-w-0 text-xs font-medium text-fd-foreground"
									itemClassName="truncate"
								/>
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
								<Swap
									from="API credits, 1 pack"
									to="Email credits, 1 pack"
									className="text-sm font-medium text-fd-foreground"
								/>
								<Swap
									from="KES 500"
									to="KES 300"
									className="shrink-0 justify-items-end text-sm font-semibold text-fd-foreground tabular-nums"
								/>
							</span>
							<span className="flex items-center gap-1.5 text-[11px] text-fd-muted-foreground">
								<CheckIcon className="size-3 text-[var(--senly-color-success-subtle-foreground)]" />
								Within spending limit
							</span>
						</div>
						<div className="flex flex-col gap-2">
							<div className="flex items-center justify-between gap-3 text-[11px] text-fd-muted-foreground">
								<span>Approvals</span>
								<span className="grid font-mono">
									<span
										data-pf-anim=""
										className="pf-agents__count-from col-start-1 row-start-1"
									>
										1 of 2
									</span>
									<span
										data-pf-anim=""
										className="pf-agents__count-to col-start-1 row-start-1"
									>
										2 of 2
									</span>
								</span>
							</div>
							<span className="grid grid-cols-2 gap-1">
								<span className="h-1.5 rounded-full bg-brand" />
								<span className="grid">
									<span className="col-start-1 row-start-1 h-1.5 rounded-full bg-fd-foreground/10" />
									<span
										data-pf-anim=""
										className="pf-agents__fill col-start-1 row-start-1 h-1.5 rounded-full bg-brand"
									/>
								</span>
							</span>
						</div>
						<div className="grid grid-cols-2 gap-2">
							<span className="flex h-8 items-center justify-center rounded-lg border border-fd-border text-xs font-medium text-fd-foreground">
								Decline
							</span>
							<span
								data-pf-anim=""
								className="pf-agents__approve flex h-8 items-center justify-center rounded-lg bg-fd-foreground text-xs font-medium text-fd-background"
							>
								Approve
							</span>
						</div>
					</div>
					<ApprovedOrder
						agent="Research assistant"
						className="pf-agents__research col-start-1 row-start-1 self-start"
						animated
					/>
				</div>
				<ApprovedOrder agent="Docs assistant" />
			</div>
		</div>
	);
}
