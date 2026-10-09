import { ArrowLink } from "@/components/studio/window";

import { CommandChip } from "./kit/client";
import { highlightRunCommands } from "./kit/highlight";
import { Section } from "./kit/section";
import { StudioShowcase } from "./studio-showcase";

export async function Studio() {
	const commands = await highlightRunCommands("@senly/studio");
	return (
		<Section
			id="studio"
			wide
			label="Studio"
			title="Every customer, webhook delivery and SQL query"
			lede="Senly Studio opens a Senly app's customers and invoices, streams new events, retries failed webhook deliveries and runs SQL."
			actionSlot={
				<div className="flex flex-wrap items-center gap-x-4 gap-y-2">
					<CommandChip run={commands} />
					<ArrowLink href="/studio" className="-my-1">
						Explore Studio
					</ArrowLink>
				</div>
			}
			compose={(header) => <StudioShowcase header={header} />}
		/>
	);
}
