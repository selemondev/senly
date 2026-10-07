import { GITHUB_URL } from "@/lib/site";

import "./closing.css";
import { InstallTabs } from "./install-tabs";

/** Closes the CLI story on the terminal's own surface, edge to edge like the bands. */
export function Closing() {
	return (
		<section
			id="get-started"
			data-playback-scope=""
			aria-labelledby="get-started-title"
			className="ml-[calc(50%-50vw+var(--scrollbar-width,0px)/2)] w-[calc(100vw-var(--scrollbar-width,0px))] scroll-mt-16 border-t border-white/10 bg-[#16161a] px-5 text-white [color-scheme:dark] sm:px-10"
		>
			<div className="mx-auto flex max-w-3xl flex-col items-center gap-10 py-20 text-center sm:py-28 lg:py-32">
				<div className="flex flex-col items-center gap-4">
					<h2
						id="get-started-title"
						className="font-display text-4xl leading-[1.05] font-semibold tracking-[-0.03em] text-balance text-white sm:text-5xl lg:text-6xl"
					>
						Billing in 5 minutes.
					</h2>
					<p className="max-w-lg text-base text-balance text-white/65 md:text-lg">
						Free and open source. Your database, your keys.
					</p>
				</div>
				<InstallTabs
					kind="run"
					surface="terminal"
					cursor={
						<span
							aria-hidden="true"
							className="closing-cursor ml-[0.1em] inline-block h-[1.1em] w-[0.6em] translate-y-[0.2em] bg-white/70"
						/>
					}
				/>
				<div className="flex flex-wrap items-center justify-center gap-3">
					<a
						href="/docs"
						// The ember border's inner fill is the page background; here it is the section's.
						className="btn-ember inline-flex min-h-11 items-center px-4 text-sm font-medium text-white [--color-fd-background:#16161a] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"
					>
						Get started
					</a>
					<a
						href={GITHUB_URL}
						target="_blank"
						rel="noreferrer"
						className="inline-flex min-h-11 items-center rounded-lg border border-white/15 bg-white/[0.04] px-4 text-sm font-medium text-white transition-colors hover:bg-white/10 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"
					>
						View on GitHub
						<span className="sr-only"> (opens in a new tab)</span>
					</a>
				</div>
				<p className="font-mono text-xs text-white/60">
					PostgreSQL or MySQL · ioredis or Upstash · 16 frameworks
				</p>
			</div>
		</section>
	);
}
