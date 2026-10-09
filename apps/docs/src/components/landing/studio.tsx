import { ArrowLink } from "@/components/studio/window";

import { CommandChip } from "./kit/client";
import { highlightCommand } from "./kit/highlight";
import { Section } from "./kit/section";
import { StudioShowcase } from "./studio-showcase";

const COMMAND = "bunx @senly/studio";

export async function Studio() {
	const tokens = await highlightCommand(COMMAND);
	return (
		<Section
			id="studio"
			wide
			label="Studio"
			title="Every customer, webhook delivery and SQL query"
			lede="Senly Studio opens a Senly app's customers and invoices, streams new events, retries failed webhook deliveries and runs SQL."
			actionSlot={
				<div className="flex flex-wrap items-center gap-x-6 gap-y-2">
					<CommandChip command={COMMAND} tokens={tokens} />
					<ArrowLink href="/studio" className="-my-1">
						Explore Studio
					</ArrowLink>
				</div>
			}
			compose={(header) => <StudioShowcase header={header} />}
		/>
	);
}
