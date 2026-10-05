import { CodeWindow } from "@/components/landing/kit";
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
			className="relative isolate -mx-4 -mt-6 overflow-hidden border-b border-fd-border pb-12 sm:pb-20"
		>
			<HeroBackdrop />
			<div className="relative isolate overflow-hidden px-5 pt-16 pb-12 sm:px-10 sm:pt-24 sm:pb-16 lg:pt-28">
				<div className="mx-auto flex max-w-4xl flex-col items-center gap-8 text-center">
					<div className="relative flex flex-col items-center gap-5">
						<HeroCorners />
						<h1
							id="hero-title"
							className="font-display text-[2.375rem] leading-[1.05] font-semibold tracking-[-0.035em] text-balance text-fd-foreground sm:text-[3.5rem] lg:text-[4rem] xl:text-[4.5rem]"
						>
							<span className="sm:block">Billing infrastructure</span>{" "}
							<span className="sm:block">for mobile money.</span>
						</h1>
						<p className="max-w-[36rem] text-base leading-relaxed text-pretty text-fd-muted-foreground sm:text-lg">
							Accept payments, run subscriptions and bill for usage, from your
							first transaction to your millionth.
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
							<svg
								aria-hidden="true"
								viewBox="0 0 24 24"
								className="size-4"
								fill="currentColor"
							>
								<path d="M12 .297c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61C4.422 18.07 3.633 17.7 3.633 17.7c-1.087-.744.084-.729.084-.729 1.205.084 1.838 1.236 1.838 1.236 1.07 1.835 2.809 1.305 3.495.998.108-.776.417-1.305.76-1.605-2.665-.3-5.466-1.332-5.466-5.93 0-1.31.465-2.38 1.235-3.22-.135-.303-.54-1.523.105-3.176 0 0 1.005-.322 3.3 1.23.96-.267 1.98-.399 3-.405 1.02.006 2.04.138 3 .405 2.28-1.552 3.285-1.23 3.285-1.23.645 1.653.24 2.873.12 3.176.765.84 1.23 1.91 1.23 3.22 0 4.61-2.805 5.625-5.475 5.92.42.36.81 1.096.81 2.22 0 1.606-.015 2.896-.015 3.286 0 .315.21.69.825.57C20.565 22.092 24 17.592 24 12.297c0-6.627-5.373-12-12-12" />
							</svg>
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
