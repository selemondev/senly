"use client";

import {
	Accordion,
	AccordionContent,
	AccordionItem,
	AccordionTrigger,
} from "@senly/ui/react/accordion";
import { Badge } from "@senly/ui/react/badge";
import { CopyButton } from "@senly/ui/react/copy-button";
import { useState } from "react";

import { ChapterHeader } from "@/components/landing/kit/chapter-header";
import { cn } from "@/components/landing/kit/cn";
import { runCommand } from "@/components/landing/kit/install-command";
import { usePackageManager } from "@/components/landing/kit/package-manager";
import { ArrowLink } from "@/components/studio/window";

import { TerminalBackdrop } from "../media/terminal-backdrop";

const invoiceTones = {
	Upcoming: "neutral",
	Open: "info",
	Paid: "success",
} as const;

const steps = [
	{
		title: "Set the payment outcomes",
		args: 'clocks outcomes add "$CLOCK_ID" insufficient_funds,success',
		date: "Jan 31",
		label: "Scheduled",
		result: "Renewal due tomorrow",
		invoice: "Upcoming",
		attempts: 0,
	},
	{
		title: "Advance to the renewal",
		args: 'clocks advance "$CLOCK_ID" --to 1d --wait',
		date: "Feb 1",
		label: "Renewal",
		result: "Insufficient funds",
		invoice: "Open",
		attempts: 1,
	},
	{
		title: "Advance to the first retry",
		args: 'clocks advance "$CLOCK_ID" --next-event --wait',
		date: "Feb 2",
		label: "Retry",
		result: "Retry succeeded",
		invoice: "Paid",
		attempts: 2,
	},
] as const;

function RenewalTimeline({ current }: { current: number }) {
	const step = steps[current]!;
	const pastDue = step.invoice === "Open";
	return (
		<TerminalBackdrop>
			<figure className="rounded-(--senly-radius-surface) bg-fd-card text-(length:--senly-text-base) text-fd-foreground tabular-nums shadow-(--senly-shadow-floating)">
				<figcaption className="flex flex-wrap items-center justify-between gap-2 border-b border-fd-border px-4 py-4 font-medium sm:px-7">
					Monthly subscription
					<Badge
						variant="secondary"
						data-tone={pastDue ? "warning" : "success"}
					>
						{pastDue ? "Past due" : "Active"}
					</Badge>
				</figcaption>
				<ol className="grid grid-cols-3 py-6 sm:py-8">
					{steps.map(({ date, label }, index) => (
						<li
							key={date}
							aria-current={index === current ? "step" : undefined}
							className="flex flex-col items-center gap-2 text-fd-muted-foreground aria-current:text-fd-foreground"
						>
							<span
								className={cn(
									"font-medium",
									index === current && "text-brand-text",
								)}
							>
								{date}
							</span>
							<div
								className="relative flex h-9 w-full items-center justify-center"
								aria-hidden="true"
							>
								<svg
									viewBox="0 0 160 36"
									preserveAspectRatio="none"
									className="absolute inset-0 size-full text-fd-muted-foreground/40"
								>
									<path
										stroke="currentColor"
										d="M0 12v12 M10 12v12 M20 12v12 M30 12v12 M40 7v22 M50 12v12 M60 12v12 M70 12v12 M90 12v12 M100 12v12 M110 12v12 M120 7v22 M130 12v12 M140 12v12 M150 12v12"
										vectorEffect="non-scaling-stroke"
									/>
								</svg>
								<span
									className={cn(
										"relative rounded-full",
										index === current
											? "h-full w-0.5 bg-brand before:absolute before:-top-0.5 before:left-1/2 before:size-2 before:-translate-x-1/2 before:rounded-full before:bg-brand"
											: "h-5 w-px bg-fd-muted-foreground",
									)}
								/>
							</div>
							<span className="text-(length:--senly-text-sm)">{label}</span>
						</li>
					))}
				</ol>
				<div className="mx-4 border-t border-fd-border pt-5 pb-6 sm:mx-7">
					<p
						role="status"
						aria-atomic="true"
						className="font-display text-(length:--senly-text-xl) leading-tight font-medium tracking-tight text-balance"
					>
						<span className="sr-only">
							{step.date}, {pastDue ? "Past due" : "Active"}. Invoice{" "}
							{step.invoice}.{" "}
						</span>
						{step.result}
					</p>
					<dl className="mt-4 flex flex-col gap-2">
						<div className="flex items-center justify-between gap-4">
							<dt className="text-fd-muted-foreground">Invoice</dt>
							<dd className="flex">
								<Badge
									variant="secondary"
									data-tone={invoiceTones[step.invoice]}
								>
									{step.invoice}
								</Badge>
							</dd>
						</div>
						<div className="flex items-center justify-between gap-4">
							<dt className="text-fd-muted-foreground">Payment attempts</dt>
							<dd>{step.attempts}</dd>
						</div>
					</dl>
				</div>
			</figure>
		</TerminalBackdrop>
	);
}

export function Renewal() {
	const [manager] = usePackageManager();
	const [current, setCurrent] = useState(0);
	return (
		<section
			id="renewal"
			aria-labelledby="renewal-title"
			className="mx-auto grid max-w-7xl scroll-mt-12 items-center gap-8 border-b border-fd-border py-12 md:py-16 lg:grid-cols-[minmax(0,4fr)_minmax(0,5fr)] lg:gap-16"
		>
			<div className="flex min-w-0 flex-col gap-5">
				<ChapterHeader
					id="renewal"
					align="left"
					title="Test a failed renewal"
					lede="A monthly payment fails for insufficient funds. The first retry succeeds."
				/>
				<Accordion
					defaultValue={[steps[0].label]}
					onValueChange={(values) => {
						const next = steps.findIndex((step) => step.label === values[0]);
						if (next >= 0) setCurrent(next);
					}}
				>
					{steps.map(({ title, args, label }) => {
						const command = runCommand(manager, "@senlys/cli@next", args);
						return (
							<AccordionItem key={label} value={label}>
								<AccordionTrigger>{title}</AccordionTrigger>
								<AccordionContent>
									<div className="flex items-center gap-2 rounded-(--senly-radius-large) bg-fd-muted p-3">
										<code
											translate="no"
											className="min-w-0 flex-1 font-mono leading-relaxed text-fd-foreground [overflow-wrap:anywhere]"
										>
											<span aria-hidden="true" className="text-brand-text">
												%{" "}
											</span>
											{command
												.split(/("\$CLOCK_ID"|--[a-z-]+)/g)
												.map((token, i) =>
													i % 2 ? (
														<span
															key={i}
															className="whitespace-nowrap text-(--senly-color-info-subtle-foreground)"
														>
															{token}
														</span>
													) : (
														token
													),
												)}
										</code>
										<CopyButton
											key={command}
											value={command}
											subject={"command " + command}
											size="sm"
											title="Copy command"
										/>
									</div>
								</AccordionContent>
							</AccordionItem>
						);
					})}
				</Accordion>
				<div className="text-(length:--senly-text-base) leading-relaxed text-fd-muted-foreground">
					<p>
						Set{" "}
						<code translate="no" className="text-fd-foreground">
							CLOCK_ID
						</code>{" "}
						to the ID of a test clock with one subscription due tomorrow.
					</p>
					<ArrowLink href="/docs/test-clocks#dunning">
						Test payment retries
					</ArrowLink>
				</div>
			</div>
			<RenewalTimeline current={current} />
		</section>
	);
}
