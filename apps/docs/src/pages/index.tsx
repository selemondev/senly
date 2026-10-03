import { createHomeLayout } from "fumapress/layouts/home";

import { Billing } from "@/components/landing/billing";
import { Closing } from "@/components/landing/closing";
import { Emails } from "@/components/landing/emails";
import { Hero } from "@/components/landing/hero";
import { Plugins } from "@/components/landing/plugins";
import { Schema } from "@/components/landing/schema";
import { Studio } from "@/components/landing/studio";
import { UiComponents } from "@/components/landing/ui-components";
import { Webhooks } from "@/components/landing/webhooks";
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
			<Hero />
			<Billing />
			<Webhooks />
			<Emails />
			<Schema />
			<UiComponents />
			<Plugins />
			<Studio />
			<Closing />
		</HomeLayout>
	);
}

export const getConfig = async () => ({
	render: "static" as const,
	takumiOptions: { node: <OgImage title={SITE_TAGLINE} /> },
});
