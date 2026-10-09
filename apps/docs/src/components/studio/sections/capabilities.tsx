import { Section } from "@/components/landing/kit/section";

interface Capability {
	title: string;
	body: string;
}

interface CapabilityGroup {
	label: string;
	items: readonly Capability[];
}

const GROUPS: readonly CapabilityGroup[] = [
	{
		label: "API",
		items: [
			{
				title: "Customers",
				body: "Create, edit and delete customers, or open one in the table explorer filtered to its row.",
			},
			{
				title: "Products",
				body: "Create, edit, archive and delete the products on sale.",
			},
			{
				title: "Prices",
				body: "Create, duplicate and archive prices, graduated and volume tiers included.",
			},
			{
				title: "Discounts",
				body: "Create, edit and delete discounts.",
			},
			{
				title: "Payment intents",
				body: "Browse payment intents and open each one with its refunds.",
			},
			{
				title: "Transactions",
				body: "Browse transactions and open each one with its ledger entries.",
			},
			{
				title: "Receipts",
				body: "Read payment receipts straight from their table.",
			},
			{
				title: "Payment methods",
				body: "Read saved payment methods straight from their table.",
			},
			{
				title: "Subscriptions",
				body: "Cancel, pause and resume subscriptions, or keep one that was set to cancel.",
			},
			{
				title: "Invoices",
				body: "Draft invoices, edit their lines, then finalize, void or mark them uncollectible.",
			},
			{
				title: "Checkout",
				body: "Create checkout sessions and expire open ones.",
			},
			{
				title: "Usage",
				body: "Create, rename, retire and reactivate meters, and record test usage events.",
			},
			{
				title: "Events",
				body: "Filter events by type, read each payload and watch new ones arrive live.",
			},
			{
				title: "Webhooks",
				body: "Inspect endpoints and their deliveries, read the last response and retry a failed delivery.",
			},
		],
	},
	{
		label: "System",
		items: [
			{
				title: "Logs",
				body: "Follow runtime logs live and filter them by level, domain and outcome.",
			},
		],
	},
	{
		label: "Database",
		items: [
			{
				title: "Tables",
				body: "Browse the rows and structure of every table, filter rows and open one in full.",
			},
			{
				title: "SQL",
				body: "Run SQL with saved queries and history, read an EXPLAIN plan as a tree and export results as CSV, TSV or JSON.",
			},
		],
	},
	{
		label: "Reference and search",
		items: [
			{
				title: "API Reference",
				body: "Open an API reference generated from the app's OpenAPI document.",
			},
			{
				title: "Command palette",
				body: "Search the actions of the current page, or jump to a page with G and a letter.",
			},
		],
	},
];

export function StudioCapabilities() {
	return (
		<Section
			id="capabilities"
			wide
			label="Everything in Studio"
			title="Every billing object, one sidebar away."
		>
			<div className="flex flex-col gap-10">
				{GROUPS.map((group) => (
					<div key={group.label} className="flex min-w-0 flex-col gap-4">
						<h3 className="text-sm font-medium text-fd-muted-foreground">
							{group.label}
						</h3>
						<ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
							{group.items.map((item) => (
								<li
									key={item.title}
									className="flex flex-col gap-1 rounded-lg border border-fd-border bg-fd-card p-4"
								>
									<h4 className="text-sm font-medium text-fd-foreground">
										{item.title}
									</h4>
									<p className="text-sm text-pretty text-fd-muted-foreground">
										{item.body}
									</p>
								</li>
							))}
						</ul>
					</div>
				))}
			</div>
		</Section>
	);
}
