import { cn } from "../kit/cn";
import { EnvelopeIcon, fadeBottom, raised } from "./shared";

import "./emails.css";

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
			<div
				data-pf-anim=""
				className={cn(raised, "pf-emails__card w-full max-w-sm rounded-xl")}
			>
				<div className="flex flex-col gap-1 border-b border-fd-border px-5 py-4">
					<span className="text-[11px] text-fd-muted-foreground">
						billing@acme.com
					</span>
					<span className="truncate text-sm font-medium text-fd-foreground">
						Invoice #1042 is due today
					</span>
				</div>
				<div className="flex flex-col gap-4 px-5 py-5">
					<span className="truncate text-xs text-fd-muted-foreground">
						Invoice #1042 is due today.
					</span>
					<span className="flex items-center justify-between">
						<span className="text-xs text-fd-muted-foreground">Amount due</span>
						<span className="text-sm font-semibold text-fd-foreground tabular-nums">
							KES 2,500 · 20 USDC
						</span>
					</span>
					<span className="flex h-8 w-fit items-center rounded-lg bg-fd-foreground px-4 text-xs font-medium text-fd-background">
						Pay invoice
					</span>
				</div>
			</div>
			<div
				data-pf-anim=""
				className="pf-emails__inbox flex w-full max-w-sm flex-col gap-2.5"
			>
				{earlierEmails.map(({ subject, failed }) => (
					<div
						key={subject}
						className="flex w-full items-center gap-3 rounded-xl border border-fd-border px-4 py-3 text-fd-muted-foreground"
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
		</div>
	);
}
