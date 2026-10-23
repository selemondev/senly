import { uiCheckoutSnippets } from "@/lib/snippets";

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
			className="scroll-mt-16 py-14 sm:py-20"
		>
			<div className="mx-auto flex w-full max-w-7xl flex-col items-center text-center">
				<div className="flex flex-col items-center gap-3">
					<p className="text-sm font-medium text-brand-text">
						{UI_CLOSING.label}
					</p>
					<h2
						id={`${UI_CLOSING.id}-title`}
						className="font-display text-4xl leading-[1.05] font-semibold tracking-[-0.03em] text-balance text-fd-foreground sm:text-5xl"
					>
						{UI_CLOSING.title}
					</h2>
				</div>
				<FrameworkInstall
					setups={{ react, vue, svelte }}
					action={
						<a
							href="/docs"
							className="btn-ember inline-flex min-h-11 items-center px-5 text-sm font-medium text-fd-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"
						>
							Get started
						</a>
					}
				/>
			</div>
		</section>
	);
}
