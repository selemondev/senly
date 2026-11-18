import { createHomeLayout } from "fumapress/layouts/home";

import { Band } from "@/components/landing/kit";
import { ScrollbarWidth } from "@/components/landing/kit/scrollbar-width";
import { HomeContainer } from "@/components/site/home-container";
import { OgImage } from "@/components/site/og-image";
import { ReferenceDemo } from "@/components/studio/reference-demo";
import { StudioClosing } from "@/components/studio/sections/closing";
import { FeatureSection } from "@/components/studio/sections/feature";
import { StudioHero } from "@/components/studio/sections/hero";
import {
	DEMO_REFERENCE_URL,
	demoRoute,
	SHOTS,
} from "@/components/studio/shots";

const TITLE = "Senly Studio";
const DESCRIPTION =
	"Studio lists customers, invoices, webhook deliveries, usage meters and database tables, and runs SQL.";

const StudioLayout = createHomeLayout({
	layoutProps: { slots: { container: HomeContainer } },
});

export default function StudioPage() {
	return (
		<StudioLayout>
			<title>{TITLE}</title>
			<meta name="description" content={DESCRIPTION} />
			<meta property="og:title" content={TITLE} />
			<meta property="og:description" content={DESCRIPTION} />
			<ScrollbarWidth />
			<StudioHero />
			<Band tone="inverse" notch="both">
				<FeatureSection
					id="records"
					label="Customers"
					title="Customer records"
					lede="Studio shows each customer with its subscriptions, invoices, payment intents and database row."
					points={[
						"Searches customers by name, email or phone.",
						"Opens a customer's row in the customers table.",
						"Filters, sorts and counts rows in any table.",
					]}
					shot={{
						shot: SHOTS.customers,
						title: "Customers",
						crop: { origin: "100% 0%", scale: 1.18 },
					}}
					link={{
						label: "Open Customers in the live Studio",
						href: demoRoute("/customers"),
					}}
				/>
			</Band>
			<FeatureSection
				id="webhooks"
				label="Webhooks"
				title="Webhook deliveries"
				lede="Studio shows each delivery with its payload, request headers, response code and attempts."
				points={[
					"Filters deliveries by status, endpoint and time.",
					"Updates the delivery list live.",
					"Retries failed deliveries.",
				]}
				shot={{
					shot: SHOTS.webhooks,
					title: "Webhooks",
					crop: { origin: "100% 0%", scale: 1.18 },
				}}
				link={{
					label: "Open Webhooks in the live Studio",
					href: demoRoute("/webhooks"),
				}}
				reverse
			/>
			<Band tone="inverse" notch="both">
				<FeatureSection
					id="sql"
					label="Database"
					title="SQL console"
					lede="The SQL console runs queries on your billing tables and asks before running any query that changes data."
					points={[
						"Saves named queries and keeps the last 100 runs.",
						"Draws EXPLAIN ANALYZE plans as a tree.",
						"Exports results as CSV, TSV or JSON.",
					]}
					shot={{
						shot: SHOTS.sql,
						title: "SQL",
						crop: { origin: "100% 0%", scale: 1.18 },
					}}
					link={{
						label: "Open the SQL console in the live Studio",
						href: demoRoute("/database/console"),
					}}
				/>
			</Band>
			<FeatureSection
				id="usage"
				label="Usage"
				title="Usage meters"
				lede="Studio charts each meter's daily usage with a customer's measured, credited and billable totals."
				points={[
					"Creates meters that aggregate by count, sum, max or last value.",
					"Retires and reactivates meters.",
					"Records usage events for a customer.",
				]}
				shot={{
					shot: SHOTS.usage,
					title: "Usage",
					crop: { origin: "100% 0%", scale: 1.18 },
				}}
				link={{
					label: "Open Usage in the live Studio",
					href: demoRoute("/meters"),
				}}
				reverse
			/>
			<Band tone="inverse" notch="both">
				<FeatureSection
					id="reference"
					label="API"
					title="API Reference"
					lede="The API Reference lists every endpoint the application serves, plugin endpoints included."
					points={[
						"Groups operations by tag, such as Customers and Discounts.",
						"Shows each request body and cURL example.",
						"Switches between API versions.",
					]}
					media={<ReferenceDemo />}
					link={{ label: "Open the API Reference", href: DEMO_REFERENCE_URL }}
				/>
			</Band>
			<StudioClosing />
		</StudioLayout>
	);
}

export const getConfig = async () => ({
	render: "static" as const,
	takumiOptions: { node: <OgImage title={TITLE} description={DESCRIPTION} /> },
});
