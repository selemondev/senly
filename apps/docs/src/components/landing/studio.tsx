"use client";

import { type Shot, SHOTS } from "@/components/studio/shots";
import { ShotImage, StudioWindow } from "@/components/studio/window";

import { CommandChip } from "./kit/client";
import { Section } from "./kit/section";
import { Showcase, type ShowcaseView } from "./kit/showcase";

const COMMAND = "bunx senly-studio";

const VIEWS: readonly (Omit<ShowcaseView, "render"> & {
	shot: Shot;
	title: string;
})[] = [
	{
		id: "customers",
		label: "Customers",
		description:
			"Every customer as a billing record, and one action away, as its database row.",
		items: [
			"Search by name, email or phone",
			"See subscriptions and totals",
			"Open the row behind a record",
			"Create and edit customers",
		],
		shot: SHOTS.customers,
		title: "Customers",
	},
	{
		id: "webhooks",
		label: "Webhooks",
		description:
			"Each endpoint, the events it listens to, and what came back from every delivery.",
		items: [
			"List endpoints and events",
			"Count failed deliveries",
			"Read response bodies",
			"Check attempt counts",
		],
		shot: SHOTS.webhooks,
		title: "Webhooks",
	},
	{
		id: "sql",
		label: "SQL console",
		description:
			"The billing tables, open to plain SQL, with the plan behind every result.",
		items: [
			"Run saved queries",
			"Read the query plan",
			"Export CSV or JSON",
			"Browse every table",
		],
		shot: SHOTS.sql,
		title: "SQL",
	},
	{
		id: "usage",
		label: "Usage",
		description:
			"Meters for everything billed by use, and the events that feed them.",
		items: [
			"Create meters",
			"Count, sum or take the max",
			"Record test usage events",
			"Filter by status and event name",
		],
		shot: SHOTS.usage,
		title: "Usage",
	},
	{
		id: "reference",
		label: "API Reference",
		description:
			"Docs generated from the app's OpenAPI document, for the API it serves.",
		items: [
			"Browse operations by tag",
			"Read parameters and responses",
			"Switch API versions",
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
				<ShotImage shot={shot} />
			</StudioWindow>
		),
	}),
);

export function Studio() {
	return (
		<Section
			id="studio"
			wide
			label="Studio"
			title="Your billing, at a glance."
			lede="One command opens every customer, invoice and event in your browser. Nothing to deploy."
			actionSlot={
				<div className="flex flex-wrap items-center gap-x-6 gap-y-2">
					<CommandChip command={COMMAND} />
					<a
						href="/studio"
						className="group -my-1 inline-flex min-h-11 items-center gap-2 text-sm font-medium text-fd-foreground underline-offset-4 hover:underline focus-visible:underline"
					>
						Explore Studio
						<svg
							aria-hidden="true"
							viewBox="0 0 8 8"
							className="size-2 text-fd-muted-foreground transition-transform group-hover:translate-x-0.5 motion-reduce:transition-none"
							fill="currentColor"
						>
							<path d="M1.5 0.75v6.5L7 4z" />
						</svg>
					</a>
				</div>
			}
			compose={(header) => (
				<Showcase
					header={header}
					views={SHOWCASE_VIEWS}
					stageClassName="h-[17rem] [mask-composite:intersect] [mask-image:linear-gradient(to_right,transparent,#000_4%,#000_96%,transparent),linear-gradient(to_bottom,transparent,#000_8%,#000_92%,transparent)] sm:h-[28rem] lg:h-auto lg:min-h-[36rem] lg:[mask-image:linear-gradient(to_right,transparent,#000_5%,#000_95%,transparent),linear-gradient(to_bottom,transparent,#000_10%,#000_90%,transparent)]"
					cardClassName="w-[min(40rem,90%)] lg:w-[min(46rem,90%)]"
				/>
			)}
		/>
	);
}
