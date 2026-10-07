import type { ReactNode } from "react";

import { ChapterHeader } from "./kit";
import { cn } from "./kit/cn";
import {
	AgentArt,
	DiscountArt,
	EmailArt,
	EntitlementArt,
	InvoiceArt,
	SchemaArt,
	WebhookArt,
} from "./platform-art";

interface Card {
	title: string;
	body: string;
	art: ReactNode;
	/** Spans two rows at `lg`. */
	tall?: boolean;
	textAt?: "top" | "bottom";
	/** Explicit `lg` cell, so the stacked middle column survives auto-placement around tall cards. */
	place: string;
}

const cards: Card[] = [
	{
		title: "Webhooks",
		body: "Receive a signed event for every change. Verify in one call and replay any delivery.",
		art: <WebhookArt />,
		tall: true,
		place: "lg:col-start-1 lg:row-span-2 lg:row-start-1",
	},
	{
		title: "Entitlements",
		body: "Grant features, credits, license keys and files the moment a payment clears.",
		art: <EntitlementArt />,
		textAt: "bottom",
		place: "lg:col-start-2 lg:row-start-1",
	},
	{
		title: "Discounts and refunds",
		body: "Take a percentage or a fixed amount off. Refund a payment in one call.",
		art: <DiscountArt />,
		textAt: "bottom",
		place: "lg:col-start-2 lg:row-start-2",
	},
	{
		title: "Emails",
		body: "Send invoices, reminders and failed-payment notices through your email provider.",
		art: <EmailArt />,
		tall: true,
		place: "lg:col-start-3 lg:row-span-2 lg:row-start-1",
	},
	{
		title: "Schema",
		body: "Define tables once in TypeScript and get SQL for PostgreSQL or MySQL.",
		art: <SchemaArt />,
		tall: true,
		place: "lg:col-start-1 lg:row-span-2 lg:row-start-3",
	},
	{
		title: "Invoices and reminders",
		body: "Finalise invoices on schedule and remind customers before, on and after the due date.",
		art: <InvoiceArt />,
		tall: true,
		place: "lg:col-start-2 lg:row-span-2 lg:row-start-3",
	},
	{
		title: "Agent payments",
		body: "Cap what AI agents spend and require a person to approve each order.",
		art: <AgentArt />,
		tall: true,
		place: "lg:col-start-3 lg:row-span-2 lg:row-start-3",
	},
];

export function Platform() {
	return (
		<section
			id="platform"
			aria-labelledby="platform-title"
			className="scroll-mt-16 py-12 md:py-24"
		>
			<div className="mx-auto flex w-full max-w-7xl flex-col gap-8 md:gap-12">
				<ChapterHeader
					id="platform"
					label="Platform"
					title="Skip building the rest of billing"
					lede="Every piece writes to your database. A repeated callback records one payment, and a failed webhook retries for about three days."
					action={{ label: "Read the quickstart", href: "/docs" }}
				/>
				<ul className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3 lg:grid-rows-[repeat(4,minmax(18rem,auto))] lg:gap-4">
					{cards.map((card) => (
						<BentoCard key={card.title} {...card} />
					))}
				</ul>
			</div>
		</section>
	);
}

function BentoCard({ title, body, art, tall, textAt = "top", place }: Card) {
	const bottom = textAt === "bottom";
	return (
		<li
			className={cn(
				"group flex min-w-0 flex-col overflow-hidden rounded-2xl border border-fd-border bg-fd-card shadow-[0_1px_2px_rgb(0_0_0/0.03),0_4px_20px_-6px_rgb(0_0_0/0.06)] dark:shadow-[0_1px_2px_rgb(0_0_0/0.3)]",
				place,
			)}
		>
			<div
				className={cn(
					"flex flex-col gap-2 px-7 lg:px-8",
					bottom ? "order-2 pt-6 pb-7 lg:pb-8" : "pt-7 lg:pt-8",
				)}
			>
				<h3 className="font-sans text-base font-medium text-fd-foreground">
					{title}
				</h3>
				<p className="max-w-sm text-sm leading-relaxed text-pretty text-fd-muted-foreground">
					{body}
				</p>
			</div>
			<div
				aria-hidden="true"
				className={cn(
					"relative flex flex-1 flex-col overflow-hidden select-none",
					tall ? "min-h-80" : "min-h-48",
				)}
			>
				{art}
			</div>
		</li>
	);
}
