import { IndustryArt } from "./industry-art";
import { IndustryCards } from "./industry-cards";
import { Section } from "./kit";
import { usageExamples } from "./usage-examples";

export function Industries() {
	return (
		<Section
			id="industries"
			label="Industries"
			wide
			title="If you can measure it, you can bill for it."
			lede="Charge for AI tokens, compute hours, sensor readings, and kilowatt-hours."
			action={{ label: "Explore usage-based billing", href: "/docs/metering" }}
		>
			<IndustryCards
				art={usageExamples.map(({ art }) => (
					<IndustryArt key={art} kind={art} />
				))}
			/>
		</Section>
	);
}
