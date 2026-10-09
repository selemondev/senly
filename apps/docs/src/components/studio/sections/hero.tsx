import { HeroBackdrop, HeroCorners } from "@/components/landing/hero-backdrop";
import { CommandChip } from "@/components/landing/kit";
import { Replica } from "@/components/studio/replica/replica";

export const SETUP_COMMAND = "bunx senly-studio";

export function SetupGuideLink() {
	return (
		<a
			href="/docs#open-studio"
			className="group inline-flex min-h-11 items-center gap-2 rounded-lg px-2 text-sm font-medium text-fd-foreground underline-offset-4 hover:underline focus-visible:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"
		>
			Read the setup guide
			<svg
				aria-hidden="true"
				viewBox="0 0 8 8"
				className="size-2 text-fd-muted-foreground transition-transform group-hover:translate-x-0.5 motion-reduce:transition-none"
				fill="currentColor"
			>
				<path d="M1.5 0.75v6.5L7 4z" />
			</svg>
		</a>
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
							Every billing record, and the row behind it.
						</h1>
						<p className="max-w-[38rem] text-base leading-relaxed text-pretty text-fd-muted-foreground sm:text-lg">
							Senly Studio opens the customers, invoices, tables and live events
							of a Senly app in the browser. Nothing to deploy, and the data
							stays on the machine.
						</p>
					</div>
					<div className="flex flex-wrap items-center justify-center gap-3">
						<CommandChip command={SETUP_COMMAND} />
						<SetupGuideLink />
					</div>
				</div>
			</div>

			<figure className="mx-auto flex max-w-6xl flex-col gap-4 px-4 sm:px-6">
				<div className="min-w-0 rounded-xl shadow-[0_0_0_1px_rgb(0_0_0/0.03),0_2px_6px_-2px_rgb(0_0_0/0.08),0_40px_80px_-32px_rgb(0_0_0/0.32)]">
					<Replica className="h-[36rem] sm:h-[40rem] lg:h-[44rem]" />
				</div>
				<figcaption className="text-center text-sm text-fd-muted-foreground">
					Interactive demo with sample data
				</figcaption>
			</figure>
		</section>
	);
}
