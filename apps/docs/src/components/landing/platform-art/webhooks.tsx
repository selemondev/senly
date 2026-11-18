import { cn } from "../kit/cn";
import { CheckIcon, hoverMotion, raised, ReplayIcon } from "./shared";

import "./webhooks.css";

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

const arriving = "invoice.payment_succeeded";

const plainRow =
	"flex w-full max-w-sm items-center gap-3 rounded-xl border border-fd-border px-4 py-3 text-fd-muted-foreground";

function FailIcon({ className }: { className?: string }) {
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
			<path d="m6 6 4 4m0-4-4 4" />
		</svg>
	);
}

export function WebhookArt() {
	return (
		<div className="flex w-full flex-1 items-center justify-center px-5 py-8 lg:px-6">
			<div className="w-full max-w-sm [mask-image:linear-gradient(to_bottom,rgb(0_0_0/0.5),black_14%,black_80%,transparent)]">
				<div
					data-pf-anim=""
					className="pf-webhooks__feed relative flex w-full flex-col gap-2.5"
				>
					<div
						data-pf-anim=""
						className={cn(plainRow, "pf-webhooks__arriving absolute inset-x-0")}
					>
						<CheckIcon />
						<span className="min-w-0 flex-1 truncate font-mono text-xs">
							{arriving}
						</span>
						<span className="font-mono text-[11px]">200</span>
					</div>
					{deliveries.map((event) =>
						event === replayed ? (
							<div
								key={event}
								className={cn(
									raised,
									"flex w-full max-w-sm items-center gap-2.5 rounded-xl px-3.5 py-3.5",
								)}
							>
								<span className="grid shrink-0 [&>*]:col-start-1 [&>*]:row-start-1">
									<span data-pf-anim="" className="pf-webhooks__ok flex">
										<CheckIcon className="text-[var(--senly-color-success-subtle-foreground)]" />
									</span>
									<span data-pf-anim="" className="pf-webhooks__fail flex">
										<FailIcon className="text-[var(--senly-color-destructive-subtle-foreground)]" />
									</span>
								</span>
								<span className="min-w-0 flex-1 truncate font-mono text-xs text-fd-foreground">
									{event}
								</span>
								<span className="hidden font-mono text-[11px] sm:max-lg:grid xl:grid [&>*]:col-start-1 [&>*]:row-start-1">
									<span
										data-pf-anim=""
										className="pf-webhooks__ok-code text-fd-muted-foreground"
									>
										200
									</span>
									<span
										data-pf-anim=""
										className="pf-webhooks__fail-code text-[var(--senly-color-destructive-subtle-foreground)]"
									>
										500
									</span>
								</span>
								<span
									data-pf-anim=""
									className="pf-webhooks__replay inline-flex items-center gap-1 rounded-md border border-fd-border px-2 py-1 text-[11px] font-medium text-brand-text"
								>
									<span
										data-pf-anim=""
										className="pf-webhooks__spin inline-flex"
									>
										<ReplayIcon
											className={cn(
												hoverMotion,
												"size-3 motion-safe:group-hover:-rotate-180",
											)}
										/>
									</span>
									<span className="lg:max-xl:sr-only">Replay</span>
								</span>
							</div>
						) : (
							<div key={event} className={plainRow}>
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
		</div>
	);
}
