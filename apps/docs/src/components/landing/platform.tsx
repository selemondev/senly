import type { CSSProperties, ReactNode } from "react";

import { ChapterHeader } from "./kit";
import { cn } from "./kit/cn";
import { AgentArt } from "./platform-art/agents";
import { SchemaArt } from "./platform-art/database";
import { DiscountArt } from "./platform-art/discounts";
import { EmailArt } from "./platform-art/emails";
import { EntitlementArt } from "./platform-art/entitlements";
import { InvoiceArt } from "./platform-art/invoices";
import { PlatformGrid } from "./platform-art/platform-grid";
import { WebhookArt } from "./platform-art/webhooks";

/** Seconds between one card's main beat and the next, so the cards take turns in reading order. */
const BEAT_GAP = 2;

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
		body: "Hear about every payment and renewal as it happens. Resend any you missed.",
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
		body: "Take a percentage or a fixed amount off. Refund a payment whenever you need to.",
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
		title: "Your database",
		body: "Keep every billing record in your own PostgreSQL or MySQL database.",
		art: <SchemaArt />,
		tall: true,
		place: "lg:col-start-1 lg:row-span-2 lg:row-start-3",
	},
	{
		title: "Invoices and reminders",
		body: "Send invoices on time and remind customers before, on and after the due date.",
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
			data-playback-scope=""
			aria-labelledby="platform-title"
			className="scroll-mt-16 py-12 md:py-24"
		>
			<div className="mx-auto flex w-full max-w-7xl flex-col gap-8 md:gap-12">
				<ChapterHeader
					id="platform"
					label="Platform"
					title="No payment lost. None counted twice."
					lede="Invoices, refunds, emails and access come included, so you never build the rest of billing."
					action={{
						label: "Set up billing",
						href: "/docs/manual-setup#create-billing",
					}}
				/>
				<PlatformGrid className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3 lg:grid-rows-[repeat(4,minmax(18rem,auto))] lg:gap-4">
					{cards.map((card, index) => (
						<BentoCard key={card.title} {...card} delay={index * BEAT_GAP} />
					))}
				</PlatformGrid>
			</div>
		</section>
	);
}

function BentoCard({
	title,
	body,
	art,
	tall,
	textAt = "top",
	place,
	delay,
}: Card & { delay: number }) {
	const bottom = textAt === "bottom";
	// SAFETY: custom property names are valid style keys; React passes them through setProperty.
	const style = { "--pf-delay": delay } as CSSProperties;
	return (
		<li
			style={style}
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
