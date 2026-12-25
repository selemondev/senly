import { ArrowLink } from "@/components/studio/window";

import { CommandChip } from "./kit/client";
import { highlightRunCommands } from "./kit/highlight";
import { Section } from "./kit/section";
import { StudioShowcase } from "./studio-showcase";

export async function Studio() {
	const commands = await highlightRunCommands("@senlys/studio@next");
	return (
		<Section
			id="studio"
			wide
			label="Studio"
			title="Inspect customers, webhooks, and SQL in one workspace"
			lede="Senly Studio lets you browse customers and invoices, watch live events arrive, replay failed webhooks, and query your billing tables."
			actionSlot={
				<div className="flex flex-wrap items-center justify-center gap-x-4 gap-y-2">
					<CommandChip run={commands} />
					<ArrowLink href="/docs/studio" className="-my-1">
						Explore Studio
					</ArrowLink>
				</div>
			}
		>
			<StudioShowcase />
		</Section>
	);
}
