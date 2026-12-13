import "@senly/react/styles.css";
import { createHomeLayout } from "fumapress/layouts/home";

import { Band } from "@/components/landing/kit";
import { HomeContainer } from "@/components/site/home-container";
import { OgImage } from "@/components/site/og-image";
import { CheckoutDemo } from "@/components/ui-page/checkout-demo";
import { UI_HERO, UI_SCREENS } from "@/components/ui-page/copy";
import { InvoicesDemo } from "@/components/ui-page/invoices-demo";
import { PortalDemo } from "@/components/ui-page/portal-demo";
import { PricingDemo } from "@/components/ui-page/pricing-demo";
import { ScreenSection } from "@/components/ui-page/screen-section";
import { UiTheming } from "@/components/ui-page/theming";
import { UiClosing } from "@/components/ui-page/ui-closing";
import { UiHero } from "@/components/ui-page/ui-hero";
import { UsageDemo } from "@/components/ui-page/usage-demo";

const HomeLayout = createHomeLayout({
	layoutProps: { slots: { container: HomeContainer } },
});

const TITLE = `${UI_HERO.label} | ${UI_HERO.title}`;

function screen(id: (typeof UI_SCREENS)[number]["id"]) {
	const copy = UI_SCREENS.find((entry) => entry.id === id);
	if (!copy) throw new Error(`No copy for the ${id} screen`);
	return copy;
}

export default function UiPage() {
	return (
		<HomeLayout>
			<title>{TITLE}</title>
			<meta name="description" content={UI_HERO.lede} />
			<meta property="og:title" content={TITLE} />
			<meta property="og:description" content={UI_HERO.lede} />
			<meta property="og:image:alt" content={TITLE} />
			<meta name="twitter:title" content={TITLE} />
			<meta name="twitter:description" content={UI_HERO.lede} />
			<meta name="twitter:image:alt" content={TITLE} />
			<UiHero />
			<ScreenSection copy={screen("checkout")} demo={<CheckoutDemo />} />
			<Band tone="inverse" notch="both">
				<ScreenSection copy={screen("pricing")} demo={<PricingDemo />} />
			</Band>
			<ScreenSection copy={screen("portal")} demo={<PortalDemo />} />
			<Band tone="inverse" notch="both">
				<ScreenSection copy={screen("invoices")} demo={<InvoicesDemo />} />
			</Band>
			<ScreenSection copy={screen("usage")} demo={<UsageDemo />} />
			<Band tone="inverse" notch="both">
				<UiTheming />
			</Band>
			<UiClosing />
		</HomeLayout>
	);
}

export const getConfig = async () => ({
	render: "static" as const,
	takumiOptions: {
		node: (
			<OgImage
				variant="ui"
				section="Product"
				group="UI"
				title={UI_HERO.title}
				description={UI_HERO.lede}
				path="/ui"
				brands={[
					{ src: "og-logo:react", label: "React" },
					{ src: "og-logo:vue", label: "Vue" },
					{ src: "og-logo:svelte", label: "Svelte" },
				]}
				shot="customers"
				footerNote="Components for React, Vue and Svelte"
			/>
		),
	},
});
