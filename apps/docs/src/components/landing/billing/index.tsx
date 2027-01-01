import { Section } from "@/components/landing/kit";
import { highlightCode } from "@/components/landing/kit/highlight";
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
		summary: "Follow monthly renewals and retry failed payments.",
	},
	{
		id: "usage",
		label: "Usage",
		file: "usage.ts",
		code: snippets.usage,
		summary: "See how each API call changes the monthly bill.",
	},
	{
		id: "seats",
		label: "Seats",
		file: "seats.ts",
		code: snippets.seats,
		summary: "See how adding a seat changes the next invoice.",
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

function codeParts(id: BillingModel["id"], html: string): BillingModel["html"] {
	if (id !== "usage" && id !== "agents") return [{ text: html }];
	const fields =
		id === "usage"
			? ([
					"perCall",
					"planCurrency",
					"alternateCurrency",
					"alternateCall",
				] as const)
			: ([
					"planCurrency",
					"travelLimit",
					"alternateCurrency",
					"alternateLimit",
				] as const);
	const chunks = html.split(
		id === "usage"
			? /USD|EUR|(?<=unit_amount: <\/span><span [^>]+>)1(?=<)/g
			: /USD|EUR|150_000|140_000/g,
	);
	if (chunks.length !== fields.length + 1)
		throw new Error("Missing regional prices in " + id);
	const parts: BillingModel["html"] = [];
	for (const [index, chunk] of chunks.entries()) {
		parts.push({ text: chunk });
		const field = fields[index];
		if (field) parts.push({ field });
	}
	return parts;
}

export async function Billing() {
	const models: BillingModel[] = await Promise.all(
		MODELS.map(async ({ code, ...model }) => ({
			...model,
			html: codeParts(model.id, await highlightCode(code, "ts")),
		})),
	);
	return (
		<Section
			id="billing"
			label="Billing"
			title="Five billing models, one SDK"
			lede="Charge once, bill recurring plans, meter usage, price per seat, or cap AI agent spend from the same TypeScript API."
			action={{
				label: "Start a checkout",
				href: "/docs/checkout#creating-a-checkout-session",
			}}
			wide
		>
			<BillingStage models={models} />
		</Section>
	);
}
