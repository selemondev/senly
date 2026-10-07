import { cn } from "../kit/cn";
import { EnvelopeIcon, raised } from "./shared";

import "./invoices.css";

const schedule = [
	{
		id: "finalised",
		label: "Invoice #1042 finalised",
		note: "KES 2,500",
		state: "done",
	},
	{ id: "soon", label: "Due soon", note: "Reminder sent", state: "done" },
	{ id: "today", label: "Due today", note: "Reminder sent", state: "current" },
	{ id: "overdue", label: "Overdue", note: "If unpaid", state: "next" },
] as const;

const doneDot = "bg-[var(--senly-color-success-subtle-foreground)]";
const upcomingDot = "border border-fd-foreground/30 bg-fd-card";
const fill =
	"pf-invoices__fill absolute left-[1.3125rem] -z-10 w-px bg-[var(--senly-color-success-subtle-foreground)]";

export function InvoiceArt() {
	return (
		<div className="flex w-full flex-1 items-center justify-center px-7 py-8 lg:px-8">
			<div className="pf-invoices-mask -my-3 w-full max-w-xs py-3">
				<ol className="pf-invoices relative isolate flex w-full flex-col gap-7">
					<span className="absolute inset-y-5 left-[1.3125rem] -z-10 w-px bg-fd-foreground/15" />
					<span
						data-pf-anim=""
						className={cn(
							fill,
							"pf-invoices__fill--a top-[1.375rem] h-[4.5rem]",
						)}
					/>
					<span
						data-pf-anim=""
						className={cn(
							fill,
							"pf-invoices__fill--b top-[5.875rem] h-[calc(4.75rem+1px)]",
						)}
					/>
					{schedule.map((step) => {
						const current = step.state === "current";
						const animated = step.id === "soon" || current;
						return (
							<li
								key={step.id}
								className={cn(
									"relative flex items-center gap-3 rounded-xl px-4",
									current ? "border border-transparent py-4" : "py-3",
								)}
							>
								{current ? (
									<span
										data-pf-anim=""
										className={cn(
											raised,
											"pf-invoices__current pointer-events-none absolute -inset-px -z-10 rounded-xl",
										)}
									/>
								) : null}
								<StepDot step={step} />
								<span
									data-pf-anim={step.id === "overdue" ? undefined : ""}
									className={cn(
										"min-w-0 flex-1 truncate text-sm",
										current
											? "font-medium text-fd-foreground"
											: "text-fd-muted-foreground",
										step.id !== "overdue" && `pf-invoices__label--${step.id}`,
									)}
								>
									{step.label}
								</span>
								<span className="relative flex shrink-0">
									{step.id === "soon" ? (
										// Out of flow so the still art's label keeps its full width, and outside the
										// note because the note's blur filter clips overflowing children.
										<span
											data-pf-anim=""
											className="pf-invoices__envelope--soon absolute inset-y-0 right-full mr-1.5 flex items-center text-fd-muted-foreground max-[22.5rem]:hidden"
										>
											<EnvelopeIcon className="size-3" />
										</span>
									) : null}
									<span
										data-pf-anim={animated ? "" : undefined}
										className={cn(
											"flex items-center gap-1.5 text-xs text-fd-muted-foreground",
											animated && `pf-invoices__note--${step.id}`,
										)}
									>
										{current ? <EnvelopeIcon className="size-3" /> : null}
										{step.note}
									</span>
								</span>
							</li>
						);
					})}
				</ol>
			</div>
		</div>
	);
}

function StepDot({ step }: { step: (typeof schedule)[number] }) {
	if (step.id === "finalised") {
		return <span className={cn("size-2.5 shrink-0 rounded-full", doneDot)} />;
	}
	if (step.id === "overdue") {
		return (
			<span className="size-2.5 shrink-0 rounded-full border border-[var(--senly-color-destructive-subtle-foreground)] bg-fd-card" />
		);
	}
	const dot = "absolute inset-0 rounded-full";
	return (
		<span className="relative size-2.5 shrink-0">
			<span
				data-pf-anim=""
				className={cn(
					dot,
					upcomingDot,
					"pf-invoices__upcoming",
					`pf-invoices__upcoming--${step.id}`,
				)}
			/>
			{step.id === "soon" ? (
				<span
					data-pf-anim=""
					className={cn(dot, doneDot, "pf-invoices__done--soon")}
				/>
			) : (
				<span
					data-pf-anim=""
					className={cn(
						dot,
						"pf-invoices__current pf-invoices__marker border-2 border-brand bg-fd-card",
					)}
				/>
			)}
		</span>
	);
}
