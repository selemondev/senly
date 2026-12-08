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
		summary: "Charge once. Your customer gets access the moment they pay.",
	},
	{
		id: "subscriptions",
		label: "Subscriptions",
		file: "subscriptions.ts",
		code: snippets.subscriptions,
		summary:
			"Bill monthly or yearly. A cancelled plan stays on until the paid period ends.",
	},
	{
		id: "usage",
		label: "Usage",
		file: "usage.ts",
		code: snippets.usage,
		summary: "Meter every call. The next invoice bills exactly what was used.",
	},
	{
		id: "seats",
		label: "Seats",
		file: "seats.ts",
		code: snippets.seats,
		summary:
			"Charge per seat. Add a member and the next invoice bills one more.",
	},
	{
		id: "agents",
		label: "AI agents",
		file: "agents.ts",
		code: snippets.agents,
		summary:
			"Bill every token and search. A person approves each order, and agents stay within your spending limit.",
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
			title="Five billing models, one SDK"
			lede="Charge once, bill recurring plans, meter usage, price per seat, or cap AI agent spend from the same TypeScript API."
			action={{ label: "Start a checkout", href: "/docs#start-a-checkout" }}
			wide
		>
			<BillingStage models={models} />
		</Section>
	);
}
