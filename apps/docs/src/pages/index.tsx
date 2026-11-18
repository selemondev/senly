import { createHomeLayout } from "fumapress/layouts/home";

import { Billing } from "@/components/landing/billing";
import { Cli } from "@/components/landing/cli";
import { Closing } from "@/components/landing/closing";
import { Compare } from "@/components/landing/compare";
import { ComponentsShowcase } from "@/components/landing/components-showcase";
import { Ecosystem } from "@/components/landing/ecosystem";
import { Frameworks } from "@/components/landing/frameworks";
import { Hero } from "@/components/landing/hero";
import { Band } from "@/components/landing/kit";
import { ScrollbarWidth } from "@/components/landing/kit/scrollbar-width";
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
			<ScrollbarWidth />
			<Hero />
			<Band tone="inverse" notch="both">
				<Billing />
			</Band>
			<ComponentsShowcase />
			<Band tone="inverse" notch="both">
				<Platform />
			</Band>
			<Compare />
			<Band tone="inverse" notch="both">
				<Studio />
			</Band>
			<Frameworks />
			<Band tone="inverse" notch="both">
				<Ecosystem />
			</Band>
			<Cli />
			<Band tone="inverse" notch="top">
				<Closing />
			</Band>
		</HomeLayout>
	);
}

export const getConfig = async () => ({
	render: "static" as const,
	takumiOptions: { node: <OgImage title={SITE_TAGLINE} /> },
});
