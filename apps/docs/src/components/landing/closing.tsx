import { GITHUB_URL } from "@/lib/site";

import { ClosingField } from "./closing-field";
import { InstallTabs } from "./install-tabs";

const PROOF = [
	"16 frameworks",
	"PostgreSQL or MySQL",
	"Webhooks and retries built in",
	"MIT licensed",
];

/** The closing call to action; the page renders it inside an inverse band. */
export function Closing() {
	return (
		<section
			id="get-started"
			data-playback-scope=""
			aria-labelledby="get-started-title"
			// -mx-4 cancels the band's padding so the field reaches both edges.
			className="relative isolate -mx-4 scroll-mt-16 overflow-hidden px-5 sm:px-10"
		>
			<ClosingField />
			<div className="relative mx-auto flex max-w-3xl flex-col items-center gap-10 py-20 text-center sm:py-28 lg:py-32">
				<div className="flex flex-col items-center gap-4">
					<p className="font-mono text-xs tracking-[0.14em] text-brand-text uppercase">
						Open-source billing for mobile money
					</p>
					<h2
						id="get-started-title"
						className="font-display text-4xl leading-[1.05] font-semibold tracking-[-0.03em] text-balance text-fd-foreground sm:text-5xl lg:text-6xl"
					>
						Billing in 5 minutes.
					</h2>
					<p className="max-w-[36rem] text-base leading-relaxed text-balance text-fd-muted-foreground md:text-lg">
						One command reads your app, asks only what it can't detect, installs
						Senly and creates your tables. Your data stays in your database.
						Senly takes no cut of your revenue.
					</p>
				</div>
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
				<div className="flex w-full flex-col items-center gap-5">
					<InstallTabs kind="run" surface="band" />
					<ul className="flex flex-wrap items-center justify-center gap-x-5 gap-y-2 font-mono text-xs text-fd-muted-foreground">
						{PROOF.map((item) => (
							// Each item carries its own marker so a wrapped line never starts with a stray separator.
							<li key={item} className="flex items-center gap-2">
								<span
									aria-hidden="true"
									className="size-1 rounded-full bg-brand"
								/>
								{item}
							</li>
						))}
					</ul>
				</div>
			</div>
		</section>
	);
}
