import { uiCheckoutSnippets } from "@/lib/snippets";

import { ClosingField } from "../landing/closing-field";
import { FRAMEWORK_PACKAGES, type Framework } from "../landing/kit/framework";
import {
	highlightCode,
	highlightInstallCommands,
	langFromName,
} from "../landing/kit/highlight";
import { UI_CLOSING } from "./copy";
import { FrameworkInstall, type FrameworkSetup } from "./framework-install";

async function frameworkSetup(framework: Framework): Promise<FrameworkSetup> {
	const { name, code } = uiCheckoutSnippets[framework];
	const [commands, html] = await Promise.all([
		highlightInstallCommands(FRAMEWORK_PACKAGES[framework]),
		highlightCode(code, langFromName(name)),
	]);
	return { commands, file: { name, html } };
}

export async function UiClosing() {
	const [react, vue, svelte] = await Promise.all([
		frameworkSetup("react"),
		frameworkSetup("vue"),
		frameworkSetup("svelte"),
	]);
	return (
		<section
			id={UI_CLOSING.id}
			data-playback-scope=""
			aria-labelledby={`${UI_CLOSING.id}-title`}
			className="relative isolate -mx-4 scroll-mt-16 overflow-hidden px-5 sm:px-10"
		>
			<ClosingField />
			<div className="relative mx-auto flex w-full max-w-5xl flex-col items-center py-20 sm:py-28">
				<div className="flex flex-col items-center gap-4 text-center">
					<p className="font-mono text-xs tracking-[0.14em] text-brand-text uppercase">
						{UI_CLOSING.label}
					</p>
					<h2
						id={`${UI_CLOSING.id}-title`}
						className="font-display text-4xl leading-[1.05] font-semibold tracking-[-0.03em] text-balance text-fd-foreground sm:text-5xl lg:text-6xl"
					>
						{UI_CLOSING.title}
					</h2>
					<p className="max-w-[36rem] text-base leading-relaxed text-balance text-fd-muted-foreground md:text-lg">
						{UI_CLOSING.lede}
					</p>
				</div>
				<FrameworkInstall
					setups={{ react, vue, svelte }}
					action={
						<div className="flex flex-wrap items-center justify-center gap-3">
							<a
								href="/docs"
								className="btn-ember inline-flex min-h-11 items-center px-5 text-sm font-medium text-fd-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"
							>
								Get started
							</a>
							<a
								href="/docs/ui"
								className="inline-flex min-h-11 items-center rounded-lg border border-fd-border bg-fd-card/60 px-5 text-sm font-medium text-fd-foreground transition-colors hover:bg-fd-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"
							>
								Read the UI docs
							</a>
						</div>
					}
				/>
			</div>
		</section>
	);
}
