import { CodeWindow } from "@/components/landing/kit";
import { GitHubMark } from "@/components/landing/kit/github-mark";
import { GITHUB_URL } from "@/lib/site";
import { snippets } from "@/lib/snippets";

import { HeroBackdrop, HeroCorners } from "./hero-backdrop";
import { HeroTexture } from "./hero-texture";
import { InstallTabs } from "./install-tabs";

export function Hero() {
	return (
		<section
			id="hero"
			data-playback-scope=""
			aria-labelledby="hero-title"
			className="relative isolate -mx-4 -mt-6 overflow-hidden pb-12 sm:pb-20"
		>
			<HeroBackdrop />
			<div className="@container relative isolate overflow-hidden px-5 pt-16 pb-12 sm:px-10 sm:pt-24 sm:pb-16 lg:pt-28">
				<div className="mx-auto flex flex-col items-center gap-8 text-center">
					<div className="relative flex flex-col items-center gap-5">
						<HeroCorners />
						{/* 69rem and 78rem are the one-line title width (about 17.1em) at the lg and xl sizes; below them each phrase gets its own line so the corners hug the text. */}
						<h1
							id="hero-title"
							className="font-display text-[2.375rem] leading-[1.05] font-semibold tracking-[-0.035em] text-balance text-fd-foreground sm:text-[3.5rem] lg:text-[4rem] xl:text-[4.5rem]"
						>
							<span className="sm:max-lg:block lg:max-xl:@max-[69rem]:block xl:@max-[78rem]:block">
								Billing infrastructure
							</span>{" "}
							<span className="sm:max-lg:block lg:max-xl:@max-[69rem]:block xl:@max-[78rem]:block">
								for mobile money
							</span>
						</h1>
						<p className="max-w-[36rem] text-base leading-relaxed text-pretty text-fd-muted-foreground sm:text-lg">
							Checkout, subscriptions and invoices for your TypeScript app, with
							every payment saved to your own database.
						</p>
					</div>
					<div className="flex flex-wrap items-center justify-center gap-3">
						<a
							href="/docs"
							className="btn-ember inline-flex min-h-11 items-center px-4 text-sm font-medium text-fd-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"
						>
							Get started
						</a>
						<a
							href={GITHUB_URL}
							target="_blank"
							rel="noreferrer"
							className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-fd-border bg-fd-card/60 px-4 text-sm font-medium text-fd-foreground transition-colors hover:bg-fd-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"
						>
							<GitHubMark className="size-4" />
							View on GitHub
							<span className="sr-only"> (opens in a new tab)</span>
						</a>
					</div>
					<InstallTabs className="text-left" />
				</div>
			</div>

			<div className="mx-auto max-w-5xl px-4 sm:px-6">
				<div className="relative isolate min-w-0 overflow-hidden rounded-2xl p-3 sm:p-8 lg:p-12">
					<HeroTexture />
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
		</section>
	);
}
