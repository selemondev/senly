import { Section } from "@/components/landing/kit";
import { CommandChip } from "@/components/landing/kit/client";

import { UiShowcase } from "./ui-showcase";

export function UiComponents() {
	return (
		<Section
			id="ui"
			label="UI"
			title="Components for every billing screen."
			lede="Accessible React components that take your brand's colors, in light and dark."
			actionSlot={<CommandChip install="@senly/ui" />}
		>
			<UiShowcase />
		</Section>
	);
}
