import { HeroBackdrop, HeroCorners } from "@/components/landing/hero-backdrop";
import { CommandChip } from "@/components/landing/kit";
import { LiveDemo } from "@/components/studio/live-demo";
import { ArrowLink } from "@/components/studio/window";

export const SETUP_COMMAND = "bunx @senly/studio";

export function SetupGuideLink() {
	return (
		<ArrowLink href="/docs#open-studio" className="px-2">
			Read the setup guide
		</ArrowLink>
	);
}

export function StudioHero() {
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
						<p className="text-sm font-medium text-brand-text">Senly Studio</p>
						<h1
							id="hero-title"
							className="font-display text-[2.375rem] leading-[1.05] font-semibold tracking-[-0.035em] text-balance text-fd-foreground sm:text-[3.5rem] lg:text-[4rem]"
						>
							Customers, invoices and their database rows.
						</h1>
						<p className="max-w-[38rem] text-base leading-relaxed text-pretty text-fd-muted-foreground sm:text-lg">
							Senly Studio runs on 127.0.0.1 and opens a Senly app's customers,
							invoices, webhook deliveries and tables. Nothing is deployed, and
							no record leaves the machine.
						</p>
					</div>
					<div className="flex flex-wrap items-center justify-center gap-3">
						<CommandChip command={SETUP_COMMAND} />
						<SetupGuideLink />
					</div>
				</div>
			</div>

			<div className="mx-auto max-w-6xl px-4 sm:px-6">
				<LiveDemo />
			</div>
		</section>
	);
}
