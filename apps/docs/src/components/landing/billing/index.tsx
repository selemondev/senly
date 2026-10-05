import { highlightCode, Section } from "@/components/landing/kit";
import { snippets } from "@/lib/snippets";

import { BillingStage, type BillingModel } from "./stage";

const MODELS = [
	{
		id: "one-time",
		label: "One-time",
		file: "one-time.ts",
		code: snippets.oneTime,
		summary: "Sell anything once. The order unlocks the moment payment clears.",
	},
	{
		id: "subscriptions",
		label: "Subscriptions",
		file: "subscriptions.ts",
		code: snippets.subscriptions,
		summary: "Monthly or yearly plans that renew on their own.",
	},
	{
		id: "usage",
		label: "Usage",
		file: "usage.ts",
		code: snippets.usage,
		summary: "Count every call and bill for exactly what was used.",
	},
	{
		id: "seats",
		label: "Seats",
		file: "seats.ts",
		code: snippets.seats,
		summary: "Charge per seat. The bill follows the team as it grows.",
	},
	{
		id: "agents",
		label: "AI agents",
		file: "agents.ts",
		code: snippets.agents,
		summary:
			"Let agents do the busywork, bill every step they take, and approve what they spend.",
	},
] as const;

export async function Billing() {
	const models: BillingModel[] = await Promise.all(
		MODELS.map(async ({ code, ...model }) => ({
			...model,
			html: await highlightCode(code, "ts"),
		})),
	);
	return (
		<Section
			id="billing"
			label="Billing"
			title="Charge any way you like"
			lede="One-time sales, subscriptions, usage, seats and AI agents. Each takes a few lines of code, and your customer sees the result straight away."
			action={{ label: "Read the quickstart", href: "/docs" }}
			wide
		>
			<BillingStage models={models} />
		</Section>
	);
}
