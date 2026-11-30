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
			title="Customers, webhooks and SQL"
			lede="Studio opens customers and invoices, shows new events as they arrive, retries failed webhook deliveries and runs SQL."
			actionSlot={
				<div className="flex flex-wrap items-center justify-center gap-x-4 gap-y-2">
					<CommandChip run={commands} />
					<ArrowLink href="/studio" className="-my-1">
						Explore Studio
					</ArrowLink>
				</div>
			}
		>
			<StudioShowcase />
		</Section>
	);
}
