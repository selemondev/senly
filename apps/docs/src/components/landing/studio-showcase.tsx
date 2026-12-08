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
			"View each customer with their subscriptions, invoices, payment intents, and database row.",
		shot: SHOTS.customers,
		title: "Customers",
	},
	{
		id: "webhooks",
		label: "Webhooks",
		description:
			"View each delivery with its status, response code, attempts, and response body.",
		shot: SHOTS.webhooks,
		title: "Webhooks",
	},
	{
		id: "sql",
		label: "SQL console",
		description:
			"Execute queries on your billing tables. Studio asks before applying a query that changes data.",
		shot: SHOTS.sql,
		title: "SQL",
	},
	{
		id: "usage",
		label: "Usage",
		description:
			"View each meter with its prices, daily usage, and recent events.",
		shot: SHOTS.usage,
		title: "Usage",
	},
	{
		id: "reference",
		label: "API Reference",
		description:
			"View every endpoint your app serves, with a cURL example for each.",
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
