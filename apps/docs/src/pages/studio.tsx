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
	"Senly Studio opens a Senly app's customers, invoices, webhook deliveries, usage meters and database tables, and runs SQL against them.";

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
					label="Customers and tables"
					title="Each customer, down to its database row."
					lede="A customer's page lists subscriptions, invoices and payment intents, and links to the customer's database row."
					points={[
						"Searches customers by name, email or phone, and shows each one's subscription and total paid.",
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
			</Band>
			<FeatureSection
				id="webhooks"
				label="Webhooks"
				title="Each delivery, and the endpoint's response."
				lede="A delivery page shows the payload, request headers, response code and body, and attempt count."
				points={[
					"Lists endpoints with the event types each one listens to and its failed deliveries in the last 24 hours.",
					"Filters deliveries by status, endpoint and the last 24 hours, and refreshes the list live.",
					"Re-queues a failed delivery so it is sent to the endpoint again.",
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
					title="SQL against the billing tables, with writes confirmed."
					lede="Reads run in a read-only transaction. INSERT, UPDATE and DELETE run after a confirmation; DDL is refused."
					points={[
						"Saves named queries and keeps the last 100 runs.",
						"Draws a JSON EXPLAIN plan as a tree and, with ANALYZE, marks the slowest node.",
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
				title="Each meter, with its prices and recorded usage."
				lede="A meter page shows a customer's measured, credited and billable usage for any date range."
				points={[
					"Creates meters that aggregate events by count, sum, max, last during period or last ever.",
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
					title="API docs that match the running app."
					lede="The Reference lists every endpoint the app serves, including the ones its plugins add."
					points={[
						"Groups operations by tag, such as Customers and Discounts.",
						"Shows each operation's request body, response codes and a cURL example.",
						"Switches between the API versions Senly supports, and opens on the one the app pins.",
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
