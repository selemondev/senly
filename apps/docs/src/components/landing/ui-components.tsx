import { CommandChip, Section } from "@/components/landing/kit";

import { UiShowcase } from "./ui-showcase";

export function UiComponents() {
	return (
		<Section
			id="ui"
			label="UI"
			title="Components for every billing screen."
			lede="Accessible React components that take your brand's colors, in light and dark."
			actionSlot={
				<CommandChip command="bun add @senly/ui" label="Copy install command" />
			}
		>
			<UiShowcase />
		</Section>
	);
}
