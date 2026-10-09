"use client";

import { type Shot, SHOTS } from "@/components/studio/shots";
import { ShotImage, StudioWindow } from "@/components/studio/window";

import { CommandChip } from "./kit/client";
import { Section } from "./kit/section";
import { Showcase, type ShowcaseView } from "./kit/showcase";

const COMMAND = "bunx @senly/studio";

const VIEWS: readonly (Omit<ShowcaseView, "render"> & {
	shot: Shot;
	title: string;
})[] = [
	{
		id: "customers",
		label: "Customers",
		description:
			"Each customer's subscriptions, invoices and payment intents, and its database row.",
		items: [
			"Search by name, email or phone",
			"See subscription and total paid",
			"Open a customer's database row",
			"Create, edit and delete customers",
		],
		shot: SHOTS.customers,
		title: "Customers",
	},
	{
		id: "webhooks",
		label: "Webhooks",
		description:
			"Each delivery from the app to an endpoint, with its status, response code and attempts.",
		items: [
			"Filter by status and endpoint",
			"Watch deliveries live",
			"Read the endpoint's response body",
			"Retry failed deliveries",
		],
		shot: SHOTS.webhooks,
		title: "Webhooks",
	},
	{
		id: "sql",
		label: "SQL console",
		description:
			"SQL on the billing tables. Reads run in a read-only transaction; INSERT, UPDATE and DELETE wait for a confirmation.",
		items: [
			"Save and rerun queries",
			"Read the EXPLAIN plan as a tree",
			"Export CSV, TSV or JSON",
			"Share a query as a link",
		],
		shot: SHOTS.sql,
		title: "SQL",
	},
	{
		id: "usage",
		label: "Usage",
		description:
			"Meters, the prices billed on them and the usage events recorded against them.",
		items: [
			"Create, rename and retire meters",
			"Aggregate by count, sum, max, last during period or last ever",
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
			"API docs generated from the running app's endpoints, with a cURL example per operation.",
		items: [
			"List operations by tag",
			"Read request and response bodies",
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
			title="Open your app's customers, webhooks and SQL"
			lede="Senly Studio opens a Senly app's customers and invoices, streams new events, retries failed webhook deliveries and runs SQL."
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
