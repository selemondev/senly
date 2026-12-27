import { createHomeLayout } from "fumapress/layouts/home";
import { Suspense } from "react";

import { Billing } from "@/components/landing/billing";
import { Cli } from "@/components/landing/cli";
import { Closing } from "@/components/landing/closing";
import { ComponentsShowcase } from "@/components/landing/components-showcase";
import { Ecosystem } from "@/components/landing/ecosystem";
import { Frameworks } from "@/components/landing/frameworks";
import { Hero } from "@/components/landing/hero";
import { Industries } from "@/components/landing/industries";
import { Band } from "@/components/landing/kit";
import { Platform } from "@/components/landing/platform";
import { Studio } from "@/components/landing/studio";
import { HomeContainer } from "@/components/site/home-container";
import { OgImage } from "@/components/site/og-image";
import { SITE_DESCRIPTION, SITE_TAGLINE, SITE_TITLE } from "@/lib/site";

const HomeLayout = createHomeLayout({
	layoutProps: { slots: { container: HomeContainer } },
});

export default function HomePage() {
	return (
		<HomeLayout>
			<title>{SITE_TITLE}</title>
			<meta name="description" content={SITE_DESCRIPTION} />
			<meta property="og:title" content={SITE_TITLE} />
			<meta property="og:description" content={SITE_DESCRIPTION} />
			<meta property="og:image:alt" content={SITE_TITLE} />
			<meta name="twitter:title" content={SITE_TITLE} />
			<meta name="twitter:description" content={SITE_DESCRIPTION} />
			<meta name="twitter:image:alt" content={SITE_TITLE} />
			<Hero />
			<Band tone="inverse" notch="both">
				<Suspense>
					<Billing />
				</Suspense>
			</Band>
			<Suspense>
				<Industries />
			</Suspense>
			<Band tone="inverse" notch="both">
				<Suspense>
					<Platform />
				</Suspense>
			</Band>
			<Suspense>
				<ComponentsShowcase />
			</Suspense>
			<Band tone="inverse" notch="both">
				<Suspense>
					<Studio />
				</Suspense>
			</Band>
			<Suspense>
				<Frameworks />
			</Suspense>
			<Band tone="inverse" notch="both">
				<Suspense>
					<Ecosystem />
				</Suspense>
			</Band>
			<Suspense>
				<Cli />
			</Suspense>
			<Band tone="inverse" notch="top">
				<Suspense>
					<Closing />
				</Suspense>
			</Band>
		</HomeLayout>
	);
}

export const getConfig = async () => ({
	render: "static" as const,
	takumiOptions: {
		node: (
			<OgImage
				variant="home"
				title={SITE_TAGLINE}
				description="Open-source billing for TypeScript applications. Checkout, subscriptions, usage metering, invoices, and a customer portal in your own database."
				path="/"
				shot="usage"
			/>
		),
	},
});
