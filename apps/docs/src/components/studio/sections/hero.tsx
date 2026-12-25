import { HeroBackdrop, HeroCorners } from "@/components/landing/hero-backdrop";
import { HeroEnd } from "@/components/landing/hero-end";
import { CommandChip } from "@/components/landing/kit";
import { highlightRunCommands } from "@/components/landing/kit/highlight";
import { LiveDemo } from "@/components/studio/live-demo";
import { ArrowLink } from "@/components/studio/window";

export const STUDIO_PACKAGE = "@senlys/studio@next";
export const STUDIO_SETUP_URL = "/docs/studio/launch";

function SetupGuideLink() {
	return (
		<ArrowLink href={STUDIO_SETUP_URL} className="px-2">
			Read the setup guide
		</ArrowLink>
	);
}

export async function StudioHero() {
	const commands = await highlightRunCommands(STUDIO_PACKAGE);
	return (
		<section
			id="hero"
			aria-labelledby="hero-title"
			className="relative isolate -mt-6 ml-[calc(50%-50cqw)] w-[100cqw] overflow-hidden pb-12 sm:pb-20"
		>
			<HeroBackdrop />
			<div className="relative px-5 pt-16 pb-12 sm:px-10 sm:pt-24 sm:pb-16 lg:pt-28">
				<div className="mx-auto flex max-w-4xl flex-col items-center gap-8 text-center">
					<div className="relative flex flex-col items-center gap-5">
						<HeroCorners />
						<h1
							id="hero-title"
							className="font-display text-[2.375rem] leading-[1.05] font-semibold tracking-[-0.035em] text-balance text-fd-foreground sm:text-[3.5rem] lg:text-[4rem]"
						>
							The devtool for billing data
						</h1>
						<p className="max-w-[38rem] text-base leading-relaxed text-pretty text-fd-muted-foreground sm:text-lg">
							Inspect customers, invoices, webhook deliveries, BullMQ queues,
							usage meters and database tables, or query PostgreSQL directly.
						</p>
					</div>
					<div className="flex flex-wrap items-center justify-center gap-3">
						<CommandChip run={commands} />
						<SetupGuideLink />
					</div>
				</div>
			</div>

			<div className="mx-auto max-w-[82rem] px-4">
				<LiveDemo />
			</div>
			<HeroEnd />
		</section>
	);
}
