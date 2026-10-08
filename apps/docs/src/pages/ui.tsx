import { createHomeLayout } from "fumapress/layouts/home";

import { Band } from "@/components/landing/kit";
import { ScrollbarWidth } from "@/components/landing/kit/scrollbar-width";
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
			<ScrollbarWidth />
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
			<Band tone="inverse" notch="top">
				<UiTheming />
				<UiClosing />
			</Band>
		</HomeLayout>
	);
}

export const getConfig = async () => ({
	render: "static" as const,
	takumiOptions: { node: <OgImage title={UI_HERO.title} /> },
});
