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
	"Browse the billing records, database tables, SQL and webhooks of a local Senly app.";
const OPEN_IN_STUDIO = "Open in the live Studio";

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
				title="Billing objects, down to the SQL row."
				lede="Every customer opens as a billing record and, one action away, as the database row that stores it."
				points={[
					"Lists customers with their subscription and total paid.",
					"Opens any customer in the table explorer, filtered to its row.",
					"Browses the rows and structure of every table.",
				]}
				shots={[
					{ shot: SHOTS.database, title: "Tables" },
					{ shot: SHOTS.customers, title: "Customers" },
				]}
				link={{ label: OPEN_IN_STUDIO, href: demoRoute("/customers") }}
			/>
			<FeatureSection
				id="webhooks"
				label="Webhooks"
				title="Every endpoint, and every delivery to it."
				lede="Each delivery keeps the event it carried, the endpoint's last response and the number of attempts."
				points={[
					"Lists endpoints with the events they listen to.",
					"Counts the failed deliveries of the last 24 hours.",
					"Shows the status code and body each endpoint returned.",
				]}
				shots={[{ shot: SHOTS.webhooks, title: "Webhooks" }]}
				link={{ label: OPEN_IN_STUDIO, href: demoRoute("/webhooks") }}
				reverse
			/>
			<Band tone="inverse" notch="both">
				<FeatureSection
					id="sql"
					label="SQL console"
					title="Query the billing tables directly."
					lede="Saved queries, results that export to CSV or JSON, and a query plan that shows where the time went."
					points={[
						"Runs SQL with saved queries and a query history.",
						"Reads an EXPLAIN plan as a tree.",
						"Exports results as CSV, TSV or JSON.",
					]}
					shots={[{ shot: SHOTS.sql, title: "SQL" }]}
					link={{
						label: OPEN_IN_STUDIO,
						href: demoRoute("/database/console"),
					}}
				/>
			</Band>
			<FeatureSection
				id="usage"
				label="Usage"
				title="Test metered billing before launch."
				lede="Studio records test usage events against a meter, so metered prices can be checked without a script."
				points={[
					"Lists meters with their event name and aggregation.",
					"Creates, renames, retires and reactivates meters.",
					"Records a test usage event for a customer.",
				]}
				shots={[{ shot: SHOTS.usage, title: "Usage" }]}
				link={{ label: OPEN_IN_STUDIO, href: demoRoute("/meters") }}
				reverse
			/>
			<Band tone="inverse" notch="both">
				<FeatureSection
					id="reference"
					label="API Reference"
					title="The API docs for the running app."
					lede="The Reference is generated from the connected app's OpenAPI document, so it lists the operations that app serves."
					points={[
						"Groups operations by tag in a sidebar.",
						"Shows the parameters, request body and responses of each operation.",
						"Switches between the app's API versions.",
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
