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
					title="App setup"
					lede="The init command adds a billing file, route, env values and packages to a new or existing app."
					points={[
						"Detects the framework, package manager and database.",
						"Shows every file change before writing it.",
						"Creates the billing tables and coding agent rules.",
					]}
					media={media.setup}
					link={{ label: "Read the init reference", href: "/docs/cli#init" }}
				/>
			</Band>
			<FeatureSection
				id="migrations"
				label="migrate and generate"
				title="Safe migrations"
				lede="The migrate command updates the database to match the billing schema and refuses changes that lose data."
				points={[
					"Previews every change with --dry-run.",
					"Applies data-losing changes only with --accept-data-loss.",
					"Writes the same changes to a SQL file with generate.",
				]}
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
					lede="The doctor command runs nine checks, from the runtime and database to the schema and routes."
					points={[
						"Marks each check as passing, warning or failing.",
						"Prints a fix under each warning and failure.",
						"Fails a CI job when any check fails.",
					]}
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
				lede="The trigger command runs a test payment through the local app, and listen shows payment events as they arrive."
				points={[
					"Triggers succeeded, failed and cancelled payments.",
					"Sends the payment prompt to a phone number.",
					"Lists each event with its amount, reference and latency.",
				]}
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
					points={[
						"Writes rule files for six coding agents.",
						"Lists the files the agent changed.",
						"Runs the doctor checks and a type check afterwards.",
					]}
					media={media.agents}
					link={{ label: "Read the ai reference", href: "/docs/cli#ai" }}
				/>
			</Band>
			<FeatureSection
				id="scripts"
				label="--json and --yes"
				title="Scripts and CI"
				lede="Every command prints JSON with --json and exits with a code for success, failure, usage error or refusal."
				points={[
					"Prints JSON without colour or prompts.",
					"Accepts the defaults with --yes.",
					"Refuses unconfirmed changes outside a terminal.",
				]}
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
