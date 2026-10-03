import { Section } from "@/components/landing/kit";

import { buildPlayground } from "./plugins-code";
import { PluginsShowcase } from "./plugins-showcase";

export async function Plugins() {
	const playground = await buildPlayground();
	return (
		<Section
			id="plugins"
			label="Plugins"
			title="Add what you need."
			continuation="Write what you don't."
			lede="Connect sign-in, GitHub, Discord and Slack in one line each, or write your own without forking."
			action={{ label: "Read the quickstart", href: "/docs" }}
		>
			<PluginsShowcase playground={playground} />
		</Section>
	);
}
