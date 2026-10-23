import { UI_THEMING } from "./copy";
import { ThemeShowcase } from "./theme-showcase";

/** The screen sections' header plus the chapter label; the Section kit's narrower title would wrap. */
export function UiTheming() {
	return (
		<section
			id={UI_THEMING.id}
			data-playback-scope=""
			aria-labelledby={`${UI_THEMING.id}-title`}
			className="scroll-mt-16 py-10 md:py-14"
		>
			<div className="mx-auto flex w-full max-w-7xl flex-col gap-8">
				<div className="flex flex-col items-center gap-3 text-center">
					<p className="text-sm font-medium text-brand-text">
						{UI_THEMING.label}
					</p>
					<h2
						id={`${UI_THEMING.id}-title`}
						className="font-display text-3xl font-semibold tracking-tight text-balance text-fd-foreground sm:text-4xl"
					>
						{UI_THEMING.title}
					</h2>
					<p className="text-base text-pretty text-fd-muted-foreground">
						{UI_THEMING.lede}
					</p>
				</div>
				<ThemeShowcase />
			</div>
		</section>
	);
}
