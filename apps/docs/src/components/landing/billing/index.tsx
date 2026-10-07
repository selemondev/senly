import { highlightCode, Section } from "@/components/landing/kit";
import { snippets } from "@/lib/snippets";

import { BillingStage, type BillingModel } from "./stage";

const MODELS = [
	{
		id: "one-time",
		label: "One-time",
		file: "one-time.ts",
		code: snippets.oneTime,
		summary: "Charge once. Senly grants access the moment the payment clears.",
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
			"Bill every token and search. Agents spend within your limit, once a person approves.",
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
			title="Charge five ways with one SDK"
			lede="Pick a model to see the server code beside your customer's screen. Every snippet type-checks against the SDK."
			action={{ label: "Read the quickstart", href: "/docs" }}
			wide
		>
			<BillingStage models={models} />
		</Section>
	);
}
