import { createHomeLayout } from "fumapress/layouts/home";

import { Band } from "@/components/landing/kit";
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
	shotSrc,
} from "@/components/studio/shots";
import { WebhooksDemo } from "@/components/studio/webhooks-demo";
import { StudioWindow } from "@/components/studio/window";

const TITLE = "Senly Studio";
const DESCRIPTION =
	"Inspect customers, invoices, webhook deliveries, BullMQ queues, usage meters and database tables, or query PostgreSQL directly.";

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
			<meta
				property="og:image:alt"
				content="Senly Studio local billing dashboard"
			/>
			<meta name="twitter:title" content={TITLE} />
			<meta name="twitter:description" content={DESCRIPTION} />
			<meta
				name="twitter:image:alt"
				content="Senly Studio local billing dashboard"
			/>
			<StudioHero />
			<Band tone="inverse" notch="both">
				<FeatureSection
					id="records"
					label="Customers"
					title="Customer records"
					lede="Inspect every customer alongside their subscriptions, invoices, payment methods, balances and database rows."
					shot={{
						shot: SHOTS.customers,
						title: "Customers",
					}}
					link={{
						label: "Open Customers in the live Studio",
						href: demoRoute("/customers"),
					}}
				/>
			</Band>
			<FeatureSection
				id="jobs"
				label="Jobs"
				title="Queues and job metrics"
				lede="Monitor active, delayed, completed and failed jobs across every BullMQ queue, with 24-hour throughput charts, latency metrics and grouped errors."
				shot={{
					shot: SHOTS.jobs,
					title: "Jobs",
				}}
				link={{
					label: "Open Jobs in the live Studio",
					href: demoRoute("/jobs"),
				}}
				reverse
			/>
			<Band tone="inverse" notch="both">
				<FeatureSection
					id="webhooks"
					label="Webhooks"
					title="Webhook deliveries"
					lede="Inspect every delivery with its payload, request headers, response code, retry schedule and one-click replay."
					media={<WebhooksDemo />}
					link={{
						label: "Open Webhooks in the live Studio",
						href: demoRoute("/webhooks?view=deliveries"),
					}}
				/>
			</Band>
			<FeatureSection
				id="sql"
				label="Database"
				title="SQL console"
				lede="Query your billing tables directly with read-only safety and a confirmation step before any write statement executes."
				shot={{
					shot: SHOTS.sql,
					title: "SQL",
				}}
				link={{
					label: "Open the SQL console in the live Studio",
					href: demoRoute("/database/console"),
				}}
				reverse
			/>
			<Band tone="inverse" notch="both">
				<FeatureSection
					id="usage"
					label="Usage"
					title="Usage meters"
					lede="Chart daily metered usage alongside each customer's measured, credited and billable totals."
					shot={{
						shot: SHOTS.usage,
						title: "Usage",
					}}
					link={{
						label: "Open Usage in the live Studio",
						href: demoRoute("/meters"),
					}}
				/>
			</Band>
			<FeatureSection
				id="reference"
				label="API"
				title="API Reference"
				lede="Browse and test every endpoint your application serves, including plugin routes, against your local instance."
				media={<ReferenceDemo />}
				link={{ label: "Open the API Reference", href: DEMO_REFERENCE_URL }}
				reverse
			/>
			<Band tone="inverse" notch="both">
				<FeatureSection
					id="schema-visualizer"
					label="Database"
					title="Schema visualizer"
					lede="Drag PostgreSQL or MySQL tables around the canvas and follow the foreign keys between them."
					media={
						<StudioWindow title="Schema canvas">
							<picture>
								<source
									media="(width < 40rem)"
									srcSet={shotSrc("schema-canvas-mobile")}
									width={732}
									height={1394}
								/>
								<img
									src={shotSrc("schema-canvas")}
									alt="Schema canvas after dragging invoices, with highlighted arrows still connecting to customers and related tables."
									width={1808}
									height={1430}
									loading="lazy"
									decoding="async"
									className="block h-auto w-full"
								/>
							</picture>
						</StudioWindow>
					}
					link={{
						label: "Read the schema visualizer guide",
						href: "/docs/studio/schema-visualizer",
					}}
				/>
			</Band>
			<StudioClosing />
		</StudioLayout>
	);
}

export const getConfig = async () => ({
	render: "static" as const,
	takumiOptions: {
		node: (
			<OgImage
				variant="showcase"
				section="Product"
				group="Studio"
				title={TITLE}
				description={DESCRIPTION}
				path="/studio"
				shot="hero"
				footerNote="The local billing dashboard"
			/>
		),
	},
});
