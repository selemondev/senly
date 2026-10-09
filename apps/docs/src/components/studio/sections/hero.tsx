import { HeroBackdrop, HeroCorners } from "@/components/landing/hero-backdrop";
import { CommandChip } from "@/components/landing/kit";
import { highlightRunCommands } from "@/components/landing/kit/highlight";
import { LiveDemo } from "@/components/studio/live-demo";
import { ArrowLink } from "@/components/studio/window";

export const STUDIO_PACKAGE = "@senly/studio";

export function SetupGuideLink() {
	return (
		<ArrowLink href="/docs#open-studio" className="px-2">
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
			className="relative isolate -mx-4 -mt-6 overflow-hidden pb-12 sm:pb-20"
		>
			<HeroBackdrop />
			<div className="relative px-5 pt-16 pb-12 sm:px-10 sm:pt-24 sm:pb-16 lg:pt-28">
				<div className="mx-auto flex max-w-4xl flex-col items-center gap-8 text-center">
					<div className="relative flex flex-col items-center gap-5">
						<HeroCorners />
						<a
							href="#live-demo"
							className="group inline-flex min-h-8 items-center gap-2 rounded-full border border-fd-border bg-fd-card py-1 pr-3 pl-1 text-sm text-fd-muted-foreground transition-colors hover:text-fd-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"
						>
							<span className="rounded-full bg-fd-muted px-2 py-0.5 text-xs font-medium text-brand-text">
								Senly Studio
							</span>
							Try the real Studio on sample data
							<svg
								aria-hidden="true"
								viewBox="0 0 8 8"
								className="size-2 rotate-90 transition-transform group-hover:translate-y-0.5 motion-reduce:transition-none"
								fill="currentColor"
							>
								<path d="M1.5 0.75v6.5L7 4z" />
							</svg>
						</a>
						<h1
							id="hero-title"
							className="font-display text-[2.375rem] leading-[1.05] font-semibold tracking-[-0.035em] text-balance text-fd-foreground sm:text-[3.5rem] lg:text-[4rem]"
						>
							Customers, invoices and their database rows.
						</h1>
						<p className="max-w-[38rem] text-base leading-relaxed text-pretty text-fd-muted-foreground sm:text-lg">
							Senly Studio opens a Senly app's customers, invoices, webhook
							deliveries and database tables. Nothing is deployed, and no record
							leaves the machine.
						</p>
					</div>
					<div className="flex flex-wrap items-center justify-center gap-3">
						<CommandChip run={commands} />
						<SetupGuideLink />
					</div>
				</div>
			</div>

			{/* px-4 undoes the section's -mx-4, so the demo shares the max-w-7xl edges of the sections below. */}
			<div className="mx-auto max-w-[82rem] px-4">
				<LiveDemo />
			</div>
		</section>
	);
}
