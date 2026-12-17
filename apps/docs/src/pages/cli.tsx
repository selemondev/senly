import { createHomeLayout } from "fumapress/layouts/home";

import { buildCliMedia } from "@/components/cli/media/build-media";
import { TerminalBackdrop } from "@/components/cli/media/terminal-backdrop";
import { CliClosing } from "@/components/cli/sections/closing";
import { CLI_LEDE, CliHero } from "@/components/cli/sections/hero";
import { Renewal } from "@/components/cli/sections/renewal";
import { Band } from "@/components/landing/kit";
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
			<meta
				property="og:image:alt"
				content="Senly CLI for setup, migrations, and local test payments"
			/>
			<meta name="twitter:title" content={TITLE} />
			<meta name="twitter:description" content={DESCRIPTION} />
			<meta
				name="twitter:image:alt"
				content="Senly CLI for setup, migrations, and local test payments"
			/>
			<CliHero media={media.hero} />
			<div className="mx-auto grid w-full max-w-7xl border-t border-fd-border sm:grid-cols-2 xl:grid-cols-4">
				{[
					{
						title: "Test clocks",
						href: "/docs/cli/clock",
						body: "Advance time to test a subscription renewal without waiting for the next billing cycle.",
					},
					{
						title: "Webhook forwarding",
						href: "/docs/cli/local-webhooks",
						body: "Forward billing events to a webhook handler running on your machine.",
					},
					{
						title: "Local chains",
						href: "/docs/cli/dev",
						body: "Test USDC payments on local EVM and Solana chains with funded buyer accounts.",
					},
					{
						title: "Agent instructions",
						href: "/docs/cli/agents",
						body: "Give Claude Code, Codex and Cursor billing instructions tailored to your project.",
					},
				].map(({ title, href, body }) => (
					<section
						key={href}
						className="flex flex-col gap-2 border-fd-border py-7 max-sm:not-first:border-t sm:py-10 sm:max-xl:odd:pr-7 sm:max-xl:even:border-l sm:max-xl:even:pl-7 sm:max-xl:nth-[n+3]:border-t xl:px-8 xl:not-first:border-l xl:first:pl-0 xl:last:pr-0 xl:py-12"
					>
						<h2 className="font-display text-xl font-semibold tracking-tight">
							<a
								className="hover:text-brand-text focus-visible:outline-brand"
								href={href}
							>
								{title}
								<span
									aria-hidden="true"
									className="ml-2 text-sm font-normal text-fd-muted-foreground"
								>
									↗
								</span>
							</a>
						</h2>
						<p className="text-base leading-relaxed text-pretty text-fd-muted-foreground">
							{body}
						</p>
					</section>
				))}
			</div>
			<Band tone="inverse" notch="both">
				<FeatureSection
					id="setup"
					label="init"
					title="Application setup"
					lede="The init command adds a billing file, route, env values and packages to a new or existing application."
					media={<TerminalBackdrop>{media.setup}</TerminalBackdrop>}
					link={{ label: "Read the init reference", href: "/docs/cli/init" }}
				/>
			</Band>
			<Renewal />
			<FeatureSection
				id="scripts"
				label="--json and --yes"
				title="Scripts and CI"
				lede="Every command executes unattended with --json and --yes."
				media={<TerminalBackdrop reverse>{media.scripts}</TerminalBackdrop>}
				link={{
					label: "Read about JSON output",
					href: "/docs/cli/json-output",
				}}
				reverse
			/>
			<CliClosing />
		</CliLayout>
	);
}

export const getConfig = async () => ({
	render: "static" as const,
	takumiOptions: {
		node: (
			<OgImage
				variant="terminal"
				section="Product"
				group="CLI"
				title="Billing from the command line"
				description={DESCRIPTION}
				path="/cli"
				footerNote="Set up, migrate and test locally"
			/>
		),
	},
});
