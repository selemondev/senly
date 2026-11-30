import { createHomeLayout } from "fumapress/layouts/home";

import { buildCliMedia } from "@/components/cli/media/build-media";
import { CliClosing } from "@/components/cli/sections/closing";
import { CLI_LEDE, CliHero } from "@/components/cli/sections/hero";
import { Band } from "@/components/landing/kit";
import { ScrollbarWidth } from "@/components/landing/kit/scrollbar-width";
import { HomeContainer } from "@/components/site/home-container";
import { OgImage } from "@/components/site/og-image";
import { FeatureSection } from "@/components/studio/sections/feature";

const TITLE = "Senly CLI";
const DESCRIPTION = CLI_LEDE;

const CliLayout = createHomeLayout({
	layoutProps: { slots: { container: HomeContainer } },
});

export default async function CliPage() {
	const media = await buildCliMedia();
	return (
		<CliLayout>
			<title>{TITLE}</title>
			<meta name="description" content={DESCRIPTION} />
			<meta property="og:title" content={TITLE} />
			<meta property="og:description" content={DESCRIPTION} />
			<ScrollbarWidth />
			<CliHero media={media.hero} />
			<Band tone="inverse" notch="both">
				<FeatureSection
					id="setup"
					label="init"
					title="Application setup"
					lede="The init command adds a billing file, route, env values and packages to a new or existing application."
					media={media.setup}
					link={{ label: "Read the init reference", href: "/docs/cli#init" }}
				/>
			</Band>
			<FeatureSection
				id="migrations"
				label="migrate and generate"
				title="Safe migrations"
				lede="The migrate command updates the database to match the billing schema and refuses changes that lose data."
				media={media.migrations}
				link={{
					label: "Explore Schema migrations",
					href: "/schema#migrations",
				}}
				reverse
			/>
			<Band tone="inverse" notch="both">
				<FeatureSection
					id="checks"
					label="doctor"
					title="Setup checks"
					lede="The doctor command checks the runtime, config, database, schema, provider keys and routes."
					media={media.checks}
					link={{
						label: "Read the doctor reference",
						href: "/docs/cli#doctor",
					}}
				/>
			</Band>
			<FeatureSection
				id="payments"
				label="trigger and listen"
				title="Test payments"
				lede="The trigger command runs a test payment, and listen shows each payment event live."
				media={media.payments}
				link={{
					label: "Read the trigger reference",
					href: "/docs/cli#trigger",
				}}
				reverse
			/>
			<Band tone="inverse" notch="both">
				<FeatureSection
					id="agents"
					label="agents and ai"
					title="Coding agents"
					lede="The agents command writes billing rules for coding agents, and ai hands them a billing task."
					media={media.agents}
					link={{ label: "Read the ai reference", href: "/docs/cli#ai" }}
				/>
			</Band>
			<FeatureSection
				id="scripts"
				label="--json and --yes"
				title="Scripts and CI"
				lede="Every command runs unattended with --json and --yes."
				media={media.scripts}
				link={{
					label: "Read about JSON output",
					href: "/docs/cli#json-output",
				}}
				reverse
			/>
			<CliClosing />
		</CliLayout>
	);
}

export const getConfig = async () => ({
	render: "static" as const,
	takumiOptions: { node: <OgImage title={TITLE} description={DESCRIPTION} /> },
});
