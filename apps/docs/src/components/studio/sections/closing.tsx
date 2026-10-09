import { ClosingField } from "@/components/landing/closing-field";
import { InstallTabsView } from "@/components/landing/install-tabs-view";
import { highlightRunCommands } from "@/components/landing/kit/highlight";

import { STUDIO_PACKAGE } from "./hero";

/** The closing call to action, on the page tone so it follows the inverse Reference band. */
export async function StudioClosing() {
	const commands = await highlightRunCommands(STUDIO_PACKAGE);
	return (
		<section
			id="open-studio"
			data-playback-scope=""
			aria-labelledby="open-studio-title"
			// Full-bleed like the Band above it, so the field's edges line up with the band's.
			className="relative isolate ml-[calc(50%-50vw+var(--scrollbar-width,0px)/2)] w-[calc(100vw-var(--scrollbar-width,0px))] scroll-mt-16 overflow-hidden px-5 sm:px-10"
		>
			<ClosingField />
			<div className="relative mx-auto flex max-w-3xl flex-col items-center gap-10 py-20 text-center sm:py-28 lg:py-32">
				<div className="flex flex-col items-center gap-4">
					<p className="font-mono text-xs tracking-[0.14em] text-brand-text uppercase">
						Billing devtool
					</p>
					<h2
						id="open-studio-title"
						className="font-display text-4xl leading-[1.05] font-semibold tracking-[-0.03em] text-balance text-fd-foreground sm:text-5xl lg:text-6xl"
					>
						Every billing record, one command away.
					</h2>
					<p className="max-w-[36rem] text-base leading-relaxed text-balance text-fd-muted-foreground md:text-lg">
						One command opens the app's customers, invoices, webhook deliveries,
						usage meters and database tables.
					</p>
				</div>
				<div className="flex flex-wrap items-center justify-center gap-3">
					<a
						href="/docs#open-studio"
						className="btn-ember inline-flex min-h-11 items-center px-5 text-sm font-medium text-fd-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"
					>
						Read the setup guide
					</a>
					<a
						href="#live-demo"
						className="inline-flex min-h-11 items-center rounded-lg border border-fd-border bg-fd-card/60 px-5 text-sm font-medium text-fd-foreground transition-colors hover:bg-fd-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"
					>
						Try the live Studio
					</a>
				</div>
				<InstallTabsView commands={commands} surface="band" />
			</div>
		</section>
	);
}
