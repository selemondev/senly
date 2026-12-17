import { DeferredHeroStage } from "./deferred-hero-stage";
import { Section } from "./kit/section";

export function ComponentsShowcase() {
	return (
		<Section
			id="components"
			wide
			label="Components"
			title="Prebuilt billing components for React, Vue, and Svelte"
			lede="Embed checkout, pricing tables, customer portals, invoices, and usage charts that match your brand in light and dark mode."
			action={{ label: "Explore UI components", href: "/docs/ui" }}
		>
			<div className="ml-[calc(50%-50cqw)] w-[100cqw]">
				<DeferredHeroStage />
			</div>
		</Section>
	);
}
