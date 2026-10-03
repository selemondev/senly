import { CodeWindow } from "@/components/landing/kit";
import { GITHUB_URL } from "@/lib/site";
import { snippets } from "@/lib/snippets";

import { HeroTexture } from "./hero-texture";
import { InstallTabs } from "./install-tabs";

const tick =
	"pointer-events-none absolute z-10 hidden size-[9px] min-[1432px]:block before:absolute before:inset-x-0 before:top-1/2 before:h-px before:-translate-y-1/2 before:bg-fd-muted-foreground/60 after:absolute after:inset-y-0 after:left-1/2 after:w-px after:-translate-x-1/2 after:bg-fd-muted-foreground/60";

export function Hero() {
	return (
		<section
			id="hero"
			data-playback-scope=""
			aria-labelledby="hero-title"
			className="relative -mx-4 -mt-6 grid border-b border-fd-border min-[1400px]:border-x lg:grid-cols-[minmax(0,1fr)_minmax(0,1.15fr)]"
		>
			<span aria-hidden="true" className={`${tick} -top-[5px] -left-[5px]`} />
			<span aria-hidden="true" className={`${tick} -top-[5px] -right-[5px]`} />
			<span
				aria-hidden="true"
				className={`${tick} -bottom-[5px] -left-[5px]`}
			/>
			<span
				aria-hidden="true"
				className={`${tick} -right-[5px] -bottom-[5px]`}
			/>

			<div className="flex min-w-0 flex-col justify-center gap-8 px-5 pt-14 pb-12 sm:px-10 sm:pt-20 lg:py-24 lg:pr-10 lg:pl-8 xl:pr-12 xl:pl-14">
				<div className="flex flex-col gap-5">
					<h1
						id="hero-title"
						className="font-display text-[2.375rem] leading-[1.05] font-semibold tracking-[-0.035em] text-balance text-fd-foreground sm:text-[3.25rem] lg:text-[clamp(2.625rem,4.1vw,3.5rem)]"
					>
						<span className="sm:block">Billing infrastructure</span>{" "}
						<span className="sm:block">for mobile money.</span>
					</h1>
					<p className="max-w-[30rem] text-base leading-relaxed text-pretty text-fd-muted-foreground sm:text-lg">
						Accept one-time payments, run subscriptions, bill for usage and
						unlock what customers paid for, from your own app and your own
						database.
					</p>
				</div>
				<div className="flex flex-wrap items-center gap-3">
					<a
						href="/docs"
						className="group inline-flex min-h-11 items-center gap-2 rounded-lg border border-brand/80 bg-[linear-gradient(180deg,rgb(255_88_0/0.18),rgb(255_88_0/0.06))] px-4 text-sm font-semibold text-fd-foreground shadow-[0_0_0_3px_rgb(255_88_0/0.12),0_8px_24px_-8px_rgb(255_88_0/0.55),inset_0_1px_0_rgb(255_255_255/0.08)] transition-[box-shadow,background-color] hover:shadow-[0_0_0_4px_rgb(255_88_0/0.2),0_10px_32px_-8px_rgb(255_88_0/0.7),inset_0_1px_0_rgb(255_255_255/0.1)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"
					>
						Get started
						<svg
							aria-hidden="true"
							viewBox="0 0 16 16"
							className="size-4 transition-transform group-hover:translate-x-0.5"
							fill="none"
							stroke="currentColor"
							strokeWidth="1.5"
							strokeLinecap="round"
							strokeLinejoin="round"
						>
							<path d="M3 8h10M9 4l4 4-4 4" />
						</svg>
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
				<InstallTabs />
			</div>

			<div className="relative isolate flex min-w-0 items-center overflow-hidden border-t border-fd-border px-4 py-10 sm:px-10 sm:py-14 lg:border-t-0 lg:border-l lg:px-8 lg:py-16 xl:px-10">
				<HeroTexture />
				<div className="relative w-full min-w-0 shadow-[0_40px_80px_-24px_rgb(20_4_0/0.75)]">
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
		</section>
	);
}
