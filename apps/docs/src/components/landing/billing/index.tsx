import { Section } from "@/components/landing/kit";
import { highlightCodeNode } from "@/components/landing/kit/highlight-twoslash";
import { snippets } from "@/lib/snippets";

import { BillingStage, type BillingModel } from "./stage";

const MODELS = [
	{
		id: "one-time",
		label: "One-time",
		file: "one-time.ts",
		code: snippets.oneTime,
		summary: "Charge once. Your customer gets access when they pay.",
	},
	{
		id: "subscriptions",
		label: "Subscriptions",
		file: "subscriptions.ts",
		code: snippets.subscriptions,
		summary:
			"Bill monthly or yearly. A cancelled plan stays active until the paid period ends.",
	},
	{
		id: "usage",
		label: "Usage",
		file: "usage.ts",
		code: snippets.usage,
		summary: "Meter every call. The next invoice bills what the customer used.",
	},
	{
		id: "seats",
		label: "Seats",
		file: "seats.ts",
		code: snippets.seats,
		summary:
			"Charge per seat. When you add a member, the next invoice bills one more.",
	},
	{
		id: "agents",
		label: "AI agents",
		file: "agents.ts",
		code: snippets.agents,
		summary:
			"Bill every token and search. A person approves each order, and agents stay within your spend limit.",
	},
] as const;

export async function Billing() {
	const models: BillingModel[] = await Promise.all(
		MODELS.map(async ({ code, ...model }) => ({
			...model,
			node: await highlightCodeNode(code, "ts"),
		})),
	);
	return (
		<Section
			id="billing"
			label="Billing"
			title="Charge five ways with one SDK"
			lede="Pick a model to see the code you write and the screen your customer sees."
			action={{ label: "Start a checkout", href: "/docs#start-a-checkout" }}
			wide
		>
			<BillingStage models={models} />
		</Section>
	);
}
