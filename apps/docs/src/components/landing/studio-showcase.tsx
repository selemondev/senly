"use client";

import { SHOTS, shotSrc } from "@/components/studio/shots";
import { ShotImage, StudioWindow } from "@/components/studio/window";

import { Showcase, type ShowcaseView } from "./kit/showcase";

const VIEWS = [
	{
		id: "customers",
		label: "Customers",
		alt: "Hannah Ito’s customer record and the status of each subscription.",
		description:
			"Studio shows each customer with its subscriptions, invoices, payment intents and database row.",
		title: "Customers",
	},
	{
		id: "webhooks",
		label: "Webhooks",
		alt: "Webhook deliveries with the event and status of each delivery.",
		description:
			"Studio shows each delivery with its status, response code, attempts and response body.",
		title: "Webhooks",
	},
	{
		id: "sql",
		label: "SQL console",
		alt: "SQL query and invoice counts by customer and currency.",
		description:
			"The SQL console queries your billing tables and requires confirmation before executing any statement that changes data.",
		title: "SQL",
	},
	{
		id: "usage",
		label: "Usage",
		alt: "Bar chart of daily API calls from December 6, 2025 to January 4, 2026.",
		description:
			"Studio shows each meter with its prices, daily usage and recent usage events.",
		title: "Usage",
	},
	{
		id: "reference",
		label: "API Reference",
		alt: "Request body fields for the Create a customer endpoint.",
		description:
			"The API Reference shows every endpoint the application serves, with a cURL example for each.",
		title: "API Reference",
	},
] as const;

const SHOWCASE_VIEWS: readonly ShowcaseView[] = VIEWS.map(
	({ title, alt, ...view }) => ({
		...view,
		render: () => (
			<StudioWindow title={title}>
				<picture>
					<source
						media="(width < 40rem)"
						srcSet={shotSrc(`${view.id}-mobile`)}
						width={400}
						height={550}
					/>
					<ShotImage shot={{ ...SHOTS[view.id], alt }} />
				</picture>
			</StudioWindow>
		),
	}),
);

export function StudioShowcase() {
	return (
		<Showcase
			views={SHOWCASE_VIEWS}
			stageClassName="mx-auto w-full max-w-[25rem] grid-cols-1 sm:max-w-[40rem] lg:min-h-[40rem] lg:max-w-none lg:[mask-composite:intersect] lg:[mask-image:linear-gradient(to_right,transparent,#000_5%,#000_95%,transparent),linear-gradient(to_bottom,transparent,#000_10%,#000_90%,transparent)]"
			cardClassName="w-full lg:w-[min(54rem,92%)]"
		/>
	);
}
