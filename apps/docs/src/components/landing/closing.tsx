import { HeroTexture } from "./hero-texture";
import { InstallTabs } from "./install-tabs";

export function Closing() {
	return (
		<section
			id="get-started"
			data-playback-scope=""
			aria-labelledby="get-started-title"
			className="scroll-mt-16 py-12 md:py-24"
		>
			<div className="relative isolate mx-auto max-w-7xl overflow-hidden rounded-2xl border border-white/[0.08] shadow-[inset_0_1px_0_rgb(255_255_255/0.06)]">
				<HeroTexture />
				<div
					aria-hidden="true"
					className="absolute inset-0 bg-[radial-gradient(ellipse_70%_80%_at_50%_45%,rgb(19_19_22/0.92),rgb(19_19_22/0.7)_55%,rgb(19_19_22/0.35))]"
				/>
				<div
					aria-hidden="true"
					className="absolute inset-x-0 top-0 h-px bg-[linear-gradient(90deg,transparent,rgb(255_88_0/0.7),transparent)]"
				/>
				<div className="relative flex flex-col items-center gap-8 px-5 py-16 text-center sm:px-10 sm:py-24 lg:py-28">
					<div className="flex flex-col items-center gap-4">
						<h2
							id="get-started-title"
							className="font-display text-4xl leading-[1.05] font-semibold tracking-[-0.03em] text-balance text-white sm:text-5xl lg:text-6xl"
						>
							Start billing this afternoon.
						</h2>
						<p className="max-w-lg text-base text-balance text-white/65 md:text-lg">
							Your database. No cut of your revenue. Free and open source.
						</p>
					</div>
					<div className="flex w-full flex-col items-center gap-3 sm:w-auto sm:flex-row sm:items-end">
						<InstallTabs className="text-left sm:w-[22rem]" />
						<a
							href="/docs"
							className="group inline-flex min-h-11 shrink-0 items-center gap-2 rounded-lg border border-brand/80 bg-[linear-gradient(180deg,rgb(255_88_0/0.18),rgb(255_88_0/0.06))] px-5 text-sm font-semibold text-white shadow-[0_0_0_3px_rgb(255_88_0/0.12),0_8px_24px_-8px_rgb(255_88_0/0.55),inset_0_1px_0_rgb(255_255_255/0.08)] transition-[box-shadow,background-color] hover:shadow-[0_0_0_4px_rgb(255_88_0/0.2),0_10px_32px_-8px_rgb(255_88_0/0.7),inset_0_1px_0_rgb(255_255_255/0.1)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand sm:min-h-[46px]"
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
					</div>
				</div>
			</div>
		</section>
	);
}
