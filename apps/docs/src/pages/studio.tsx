import { createHomeLayout } from "fumapress/layouts/home";

import { Band } from "@/components/landing/kit";
import { ScrollbarWidth } from "@/components/landing/kit/scrollbar-width";
import { HomeContainer } from "@/components/site/home-container";
import { OgImage } from "@/components/site/og-image";
import { StudioClosing } from "@/components/studio/sections/closing";
import { FeatureSection } from "@/components/studio/sections/feature";
import { StudioHero } from "@/components/studio/sections/hero";
import { StudioRuntime } from "@/components/studio/sections/runtime";
import {
	DEMO_REFERENCE_URL,
	demoRoute,
	SHOTS,
} from "@/components/studio/shots";

const TITLE = "Senly Studio";
const DESCRIPTION =
	"Senly Studio runs on 127.0.0.1 and opens a Senly app's customers, invoices, webhook deliveries, usage meters and database tables.";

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
				<StudioRuntime />
			</Band>
			<FeatureSection
				id="records"
				label="Records and rows"
				title="Each customer, down to its database row."
				lede="A customer's page lists subscriptions, invoices and payment intents, and opens its database row."
				points={[
					"Searches customers by name, email or phone, with each one's subscription and total paid.",
					"Opens a customer's row in the table explorer, filtered by its id.",
					"Filters, sorts and counts the rows of any table, and lists its indexes and foreign keys.",
				]}
				shots={[
					{ shot: SHOTS.database, title: "Tables" },
					{ shot: SHOTS.customers, title: "Customers" },
				]}
				link={{
					label: "Open Customers in the live Studio",
					href: demoRoute("/customers"),
				}}
			/>
			<FeatureSection
				id="webhooks"
				label="Webhooks"
				title="Each delivery, and the endpoint's response."
				lede="A delivery page shows the payload, request headers, response code and body, and attempt count."
				points={[
					"Lists endpoints with their event count and failed deliveries in the last 24 hours.",
					"Filters deliveries by status, endpoint and time, and refreshes the list live.",
					"Re-queues a failed delivery so the app's worker sends it again.",
				]}
				shots={[{ shot: SHOTS.webhooks, title: "Webhooks" }]}
				link={{
					label: "Open Webhooks in the live Studio",
					href: demoRoute("/webhooks"),
				}}
				reverse
			/>
			<Band tone="inverse" notch="both">
				<FeatureSection
					id="sql"
					label="SQL console"
					title="Run SQL against the billing tables."
					lede="Reads run in a read-only transaction. An INSERT, UPDATE or DELETE runs only after a confirmation."
					points={[
						"Keeps named saved queries and the last 100 runs in the browser.",
						"Draws a JSON EXPLAIN plan as a tree and marks the slowest node.",
						"Downloads or copies results as CSV, TSV or JSON.",
					]}
					shots={[{ shot: SHOTS.sql, title: "SQL" }]}
					link={{
						label: "Open the SQL console in the live Studio",
						href: demoRoute("/database/console"),
					}}
				/>
			</Band>
			<FeatureSection
				id="usage"
				label="Usage"
				title="Record test usage against a meter."
				lede="A meter page shows a customer's measured, credited and billable usage for any date range."
				points={[
					"Creates meters that count events or sum a numeric property.",
					"Retires a meter so it stops accepting events, and reactivates it later.",
					"Records a test usage event for a customer, with properties and a timestamp.",
				]}
				shots={[{ shot: SHOTS.usage, title: "Usage" }]}
				link={{
					label: "Open Usage in the live Studio",
					href: demoRoute("/meters"),
				}}
				reverse
			/>
			<Band tone="inverse" notch="both">
				<FeatureSection
					id="reference"
					label="API Reference"
					title="API docs built from the running app."
					lede="The OpenAPI document is generated from the app's endpoints, so the Reference lists what it serves."
					points={[
						"Groups operations by tag, such as Customers and Discounts.",
						"Shows each operation's request body, response codes and a cURL example.",
						"Switches between the API versions the app registers.",
					]}
					shots={[{ shot: SHOTS.reference, title: "API Reference" }]}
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
