import { CodeWindow } from "@/components/landing/kit";
import { snippets } from "@/lib/snippets";

import { AgentPrompt, EvaluationPrompt } from "./agent-prompt";
import { HeroBackdrop, HeroCorners } from "./hero-backdrop";
import { HeroEnd } from "./hero-end";

export function Hero() {
	return (
		<section
			id="hero"
			data-landing-hero=""
			data-playback-scope=""
			aria-labelledby="hero-title"
			className="relative isolate -mt-6 ml-[calc(50%-50cqw)] w-[100cqw] overflow-hidden pb-12 sm:pb-20"
		>
			<HeroBackdrop />
			<div className="relative isolate overflow-hidden px-5 pt-10 pb-12 sm:px-10 sm:pt-12 sm:pb-16 lg:pt-16">
				<div className="mx-auto flex flex-col items-center gap-8 text-center">
					<EvaluationPrompt />
					<div className="relative flex flex-col items-center gap-5">
						<HeroCorners />
						<h1
							id="hero-title"
							className="font-display text-[clamp(1.75rem,9vw,2.375rem)] leading-[1.05] font-semibold tracking-[-0.035em] text-balance text-fd-foreground sm:text-[3.5rem] lg:text-[4rem] xl:text-[4.5rem]"
						>
							<span className="block">Billing infrastructure</span>{" "}
							<span className="block">for the modern era</span>
						</h1>
						<p className="max-w-[36rem] text-base leading-relaxed text-pretty text-fd-muted-foreground sm:text-lg">
							Embed checkout, subscriptions, usage metering, and invoices in
							your TypeScript app, with every record stored in your own
							database.
						</p>
					</div>
					<AgentPrompt />
				</div>
			</div>

			<div className="mx-auto max-w-5xl px-4 sm:px-6">
				<div className="relative isolate min-w-0 overflow-hidden rounded-2xl p-3 sm:p-8 lg:p-12">
					<div
						aria-hidden="true"
						className="absolute inset-0 bg-[#a32a00] bg-[url('/home/hero-texture.webp')] bg-cover bg-center"
					>
						<div className="absolute inset-0 bg-[url('/home/grain.png')] opacity-35 mix-blend-overlay" />
					</div>
					<div className="relative min-w-0 shadow-[0_40px_80px_-24px_rgb(20_4_0/0.75)]">
						<CodeWindow
							label="Senly setup"
							files={[
								{ name: "checkout.ts", code: snippets.checkout },
								{ name: "billing.ts", code: snippets.billing },
								{ name: "auth.ts", code: snippets.auth },
								{ name: "db.ts", code: snippets.db },
							]}
						/>
					</div>
				</div>
			</div>
			<HeroEnd />
		</section>
	);
}
