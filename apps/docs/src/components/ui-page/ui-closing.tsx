import { InstallTabs } from "../landing/install-tabs";
import { UI_CLOSING } from "./copy";

/** The closing call to action; the page renders it inside an inverse band. */
export function UiClosing() {
	return (
		<section
			id={UI_CLOSING.id}
			data-playback-scope=""
			aria-labelledby={`${UI_CLOSING.id}-title`}
			className="scroll-mt-16 py-14 sm:py-20"
		>
			<div className="mx-auto flex max-w-3xl flex-col items-center gap-6 text-center">
				<p className="text-sm font-medium text-brand-text">
					{UI_CLOSING.label}
				</p>
				<h2
					id={`${UI_CLOSING.id}-title`}
					className="font-display text-4xl leading-[1.05] font-semibold tracking-[-0.03em] text-balance text-fd-foreground sm:text-5xl"
				>
					{UI_CLOSING.title}
				</h2>
				<InstallTabs kind="ui" surface="band" />
				<a
					href="/docs"
					className="btn-ember inline-flex min-h-11 items-center px-5 text-sm font-medium text-fd-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"
				>
					Get started
				</a>
			</div>
		</section>
	);
}
