import { createHomeLayout } from "fumapress/layouts/home";

import { Band } from "@/components/landing/kit";
import { ScrollbarWidth } from "@/components/landing/kit/scrollbar-width";
import { HomeContainer } from "@/components/site/home-container";
import { OgImage } from "@/components/site/og-image";
import {
	FAILED_DELIVERY,
	FEATURED_CUSTOMER,
	FEATURED_METER,
	SAVED_QUERIES,
} from "@/components/studio/fixture";
import { StudioCapabilities } from "@/components/studio/sections/capabilities";
import { StudioClosing } from "@/components/studio/sections/closing";
import { FeatureSection } from "@/components/studio/sections/feature";
import { StudioHero } from "@/components/studio/sections/hero";
import { StudioRuntime } from "@/components/studio/sections/runtime";
import { CustomersView } from "@/components/studio/views/customers";
import { SqlView } from "@/components/studio/views/sql";
import { UsageView } from "@/components/studio/views/usage";
import { WebhooksView } from "@/components/studio/views/webhooks";

const TITLE = "Senly Studio";
const DESCRIPTION =
	"Browse the billing records, database tables, SQL and webhooks of a local Senly app.";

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
				lede="Every customer opens as a billing record, and one action away, as the database row that stores it."
				tryItems={[
					"Open More actions, then Open in database",
					"Compare the API ID with the row's uuid",
					"Remove the filter to see every customer",
				]}
				frameLabel="Customer record and row demo"
			>
				<CustomersView initialCustomerId={FEATURED_CUSTOMER.id} />
			</FeatureSection>
			<FeatureSection
				id="webhooks"
				label="Webhooks"
				title="Follow a webhook, then send it again."
				lede="Each delivery keeps the event, the endpoint's last response and the attempt count. A failed delivery goes back out in one click."
				tryItems={[
					"Read the endpoint's response to the failed delivery",
					"Check the status code and attempt count",
					"Retry the delivery and confirm",
				]}
				frameLabel="Webhook delivery demo"
				reverse
			>
				<WebhooksView initialDeliveryId={FAILED_DELIVERY.id} />
			</FeatureSection>
			<Band tone="inverse" notch="both">
				<FeatureSection
					id="sql"
					label="SQL console"
					title="Query the billing tables directly."
					lede="Saved queries, results that export to CSV or JSON, and a query plan that shows where the time went."
					tryItems={[
						"Pick a saved query and run it",
						"Run the EXPLAIN query to read its plan",
						"Export the result as CSV, TSV or JSON",
					]}
					frameLabel="SQL console demo"
				>
					<SqlView initialQueryId={SAVED_QUERIES[0]?.id} />
				</FeatureSection>
			</Band>
			<FeatureSection
				id="usage"
				label="Usage"
				title="Test metered billing before launch."
				lede="Record usage events against a meter and watch a customer's billable usage change, without writing a script."
				tryItems={[
					"Pick a customer in Usage for a customer",
					"Record a usage event for that customer",
					"Watch Measured and Billable go up",
				]}
				frameLabel="Usage meter demo"
				reverse
			>
				<UsageView initialMeterId={FEATURED_METER.id} />
			</FeatureSection>
			<StudioCapabilities />
			<StudioClosing />
		</StudioLayout>
	);
}

export const getConfig = async () => ({
	render: "static" as const,
	takumiOptions: { node: <OgImage title={TITLE} description={DESCRIPTION} /> },
});
