"use client";

import { type Shot, SHOTS } from "@/components/studio/shots";
import { ShotImage, StudioWindow } from "@/components/studio/window";

import { Showcase, type ShowcaseView } from "./kit/showcase";

const VIEWS: readonly (Omit<ShowcaseView, "render"> & {
	shot: Shot;
	title: string;
})[] = [
	{
		id: "customers",
		label: "Customers",
		description:
			"Studio shows each customer with its subscriptions, invoices, payment intents and database row.",
		items: [
			"Searches by name, email or phone",
			"Opens each customer's database row",
			"Creates, edits and deletes customers",
		],
		shot: SHOTS.customers,
		title: "Customers",
	},
	{
		id: "webhooks",
		label: "Webhooks",
		description:
			"Studio shows each delivery with its status, response code, attempts and response body.",
		items: [
			"Filters by status and endpoint",
			"Updates deliveries live",
			"Retries failed deliveries",
		],
		shot: SHOTS.webhooks,
		title: "Webhooks",
	},
	{
		id: "sql",
		label: "SQL console",
		description:
			"The SQL console runs queries on your billing tables and asks before running any query that changes data.",
		items: [
			"Saves and reruns queries",
			"Draws EXPLAIN plans as a tree",
			"Exports CSV, TSV or JSON",
		],
		shot: SHOTS.sql,
		title: "SQL",
	},
	{
		id: "usage",
		label: "Usage",
		description:
			"Studio shows each meter with its prices, daily usage and recent usage events.",
		items: [
			"Creates, renames and retires meters",
			"Aggregates by count, sum, max or last value",
			"Records usage events",
		],
		shot: SHOTS.usage,
		title: "Usage",
	},
	{
		id: "reference",
		label: "API Reference",
		description:
			"The API Reference shows every endpoint the application serves, with a cURL example for each.",
		items: [
			"Groups operations by tag",
			"Shows request and response bodies",
			"Switches API versions",
		],
		shot: SHOTS.reference,
		title: "API Reference",
	},
];

const SHOWCASE_VIEWS: readonly ShowcaseView[] = VIEWS.map(
	({ shot, title, ...view }) => ({
		...view,
		render: () => (
			<StudioWindow title={title}>
				<div className="overflow-hidden max-lg:[&_img]:origin-[100%_0%] max-lg:[&_img]:scale-[1.45]">
					<ShotImage shot={shot} />
				</div>
			</StudioWindow>
		),
	}),
);
export function StudioShowcase() {
	return (
		<Showcase
			views={SHOWCASE_VIEWS}
			stageClassName="h-[19rem] [mask-composite:intersect] [mask-image:linear-gradient(to_right,transparent,#000_3%,#000_97%,transparent),linear-gradient(to_bottom,transparent,#000_8%,#000_92%,transparent)] sm:h-[30rem] lg:h-auto lg:min-h-[40rem] lg:[mask-image:linear-gradient(to_right,transparent,#000_5%,#000_95%,transparent),linear-gradient(to_bottom,transparent,#000_10%,#000_90%,transparent)]"
			cardClassName="w-[min(40rem,94%)] lg:w-[min(54rem,92%)]"
		/>
	);
}
