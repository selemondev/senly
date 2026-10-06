"use client";

import type { ComponentType } from "react";

import { CommandChip } from "./kit/client";
import { Section } from "./kit/section";
import { Showcase, type ShowcaseView } from "./kit/showcase";
import {
	EventsScreen,
	PaletteScreen,
	UsageScreen,
	WebhooksScreen,
} from "./studio-screens";

const COMMAND = "bunx @senly/studio";

const VIEWS: readonly (Omit<ShowcaseView, "render"> & {
	Screen: ComponentType;
})[] = [
	{
		id: "events",
		label: "Events",
		description:
			"Every change in your account, newest first, with the full payload one click away.",
		items: [
			"Filter by event type",
			"Watch live events",
			"Inspect each payload",
			"Copy event IDs",
		],
		alt: "Senly Studio Events view: recent events such as customer.created, invoice.paid and payment_intent.succeeded with their object, ID and time, a filter by event type and a Watch live events button.",
		Screen: EventsScreen,
	},
	{
		id: "webhooks",
		label: "Webhooks",
		description:
			"Each delivery to your endpoints, what came back, and how many attempts it took.",
		items: [
			"Filter by status and endpoint",
			"Watch deliveries live",
			"Read response bodies",
			"Retry failed deliveries",
		],
		alt: "Senly Studio Webhooks view: deliveries to your endpoints with their status (Succeeded, Retrying, Failed, Pending, Sending), response code and attempts, a status filter and a Pause live deliveries button.",
		Screen: WebhooksScreen,
	},
	{
		id: "usage",
		label: "Usage",
		description:
			"Meters for everything you bill by use, and the events that feed them.",
		items: [
			"Create meters",
			"Count, sum or take the max",
			"Record test usage events",
			"Filter by status and event name",
		],
		alt: "Senly Studio Usage view: meters such as API calls (sum of quantity) and SMS sent (count) with their event names, status and creation date, and a Create meter button.",
		Screen: UsageScreen,
	},
	{
		id: "palette",
		label: "Command palette",
		description: "Get anywhere in Studio without leaving the keyboard.",
		items: [
			"Search every action",
			"Jump to any page",
			"Press G, then a letter",
			"Run page actions",
		],
		alt: "Senly Studio command palette open over the Usage view, listing Go to Customers, Products, Prices, Discounts, Payment intents and Transactions with their G shortcuts.",
		Screen: PaletteScreen,
	},
];

const SHOWCASE_VIEWS: readonly ShowcaseView[] = VIEWS.map(
	({ Screen, ...view }) => ({ ...view, render: () => <Screen /> }),
);

export function Studio() {
	return (
		<Section
			id="studio"
			wide
			label="Studio"
			title="Your billing, at a glance."
			lede="One command opens every customer, invoice and event in your browser. Nothing to deploy."
			actionSlot={<CommandChip command={COMMAND} />}
			compose={(header) => (
				<Showcase
					header={header}
					views={SHOWCASE_VIEWS}
					stageClassName="h-[26rem] [mask-composite:intersect] [mask-image:linear-gradient(to_right,transparent,#000_4%,#000_96%,transparent),linear-gradient(to_bottom,transparent,#000_10%,#000_90%,transparent)] sm:h-[32rem] lg:h-auto lg:min-h-[40rem] lg:[mask-image:linear-gradient(to_right,transparent,#000_6%,#000_94%,transparent),linear-gradient(to_bottom,transparent,#000_12%,#000_88%,transparent)]"
					cardClassName="h-[21rem] w-[min(32rem,88%)] rounded-xl shadow-[0_0_0_1px_rgb(0_0_0/0.03),0_2px_6px_-2px_rgb(0_0_0/0.08),0_24px_56px_-24px_rgb(0_0_0/0.28)] sm:h-[26rem] lg:h-[30rem] lg:w-[min(34rem,84%)] dark:shadow-[0_2px_6px_-2px_rgb(0_0_0/0.4),0_24px_56px_-24px_rgb(0_0_0/0.8)]"
					neighbourClassName="[&_[data-brand]]:border-fd-border [&_[data-brand=fill]]:bg-fd-muted [&_[data-brand=fill]]:text-fd-muted-foreground"
				/>
			)}
		/>
	);
}
