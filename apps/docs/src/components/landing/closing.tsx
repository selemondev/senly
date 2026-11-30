import { GITHUB_URL } from "@/lib/site";

import { ClosingField } from "./closing-field";
import { InstallTabs } from "./install-tabs";

export function Closing() {
	return (
		<section
			id="get-started"
			data-playback-scope=""
			aria-labelledby="get-started-title"
			className="relative isolate -mx-4 scroll-mt-16 overflow-hidden px-5 sm:px-10"
		>
			<ClosingField />
			<div className="relative mx-auto flex max-w-3xl flex-col items-center gap-10 py-20 text-center sm:py-28 lg:py-32">
				<div className="flex flex-col items-center gap-4">
					<h2
						id="get-started-title"
						className="font-display text-4xl leading-[1.05] font-semibold tracking-[-0.03em] text-balance text-fd-foreground sm:text-5xl lg:text-6xl"
					>
						Open-source billing for mobile money
					</h2>
					<p className="max-w-[36rem] text-base leading-relaxed text-balance text-fd-muted-foreground md:text-lg">
						One command adds checkout, subscriptions and invoices to your
						application. Your data stays in your database, and Senly takes no
						cut of your revenue.
					</p>
				</div>
				<InstallTabs kind="run" surface="band" />
				<div className="flex flex-wrap items-center justify-center gap-3">
					<a
						href="/docs"
						className="btn-ember inline-flex min-h-11 items-center px-5 text-sm font-medium text-fd-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"
					>
						Get started
					</a>
					<a
						href={GITHUB_URL}
						target="_blank"
						rel="noreferrer"
						className="inline-flex min-h-11 items-center rounded-lg border border-fd-border bg-fd-card/60 px-5 text-sm font-medium text-fd-foreground transition-colors hover:bg-fd-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"
					>
						View on GitHub
						<span className="sr-only"> (opens in a new tab)</span>
					</a>
				</div>
			</div>
		</section>
	);
}
