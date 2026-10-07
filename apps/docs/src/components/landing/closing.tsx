import { GITHUB_URL } from "@/lib/site";

import { ClosingAutumn } from "./closing-autumn";
import { InstallTabs } from "./install-tabs";

/** Ends the page on autumn in Kyoto, edge to edge like the bands, with momiji falling over it. */
export function Closing() {
	return (
		<section
			id="get-started"
			data-playback-scope=""
			aria-labelledby="get-started-title"
			className="relative isolate ml-[calc(50%-50vw+var(--scrollbar-width,0px)/2)] w-[calc(100vw-var(--scrollbar-width,0px))] scroll-mt-16 overflow-hidden bg-[#2a120c] px-5 text-white [color-scheme:dark] sm:px-10"
		>
			{/* Kiyomizu-dera in autumn, photo by Bhanu Singh:
			    https://unsplash.com/photos/temple-building-surrounded-by-bright-red-autumn-trees-oP50BOGpyj0
			    Unsplash License (free for commercial use, no attribution required). */}
			<picture>
				<source
					type="image/avif"
					srcSet="/landing/autumn-1200.avif 1200w, /landing/autumn-2400.avif 2400w"
					sizes="100vw"
				/>
				<source
					type="image/webp"
					srcSet="/landing/autumn-1200.webp 1200w, /landing/autumn-2400.webp 2400w"
					sizes="100vw"
				/>
				<img
					src="/landing/autumn-1200.jpg"
					srcSet="/landing/autumn-1200.jpg 1200w, /landing/autumn-2400.jpg 2400w"
					sizes="100vw"
					alt=""
					aria-hidden="true"
					loading="lazy"
					decoding="async"
					className="absolute inset-0 -z-10 size-full object-cover object-[40%_70%]"
				/>
			</picture>
			{/* Darkens the photo behind the centred content so every line clears 4.5:1. */}
			<div
				aria-hidden="true"
				className="absolute inset-0 -z-10 bg-[radial-gradient(ellipse_70%_60%_at_50%_50%,rgb(12_8_6/0.78),rgb(12_8_6/0.55)_60%,rgb(12_8_6/0.35))]"
			/>
			<ClosingAutumn />
			<div className="relative mx-auto flex max-w-3xl flex-col items-center gap-10 py-24 text-center sm:py-32 lg:py-40">
				<div className="flex flex-col items-center gap-4">
					<h2
						id="get-started-title"
						className="font-display text-4xl leading-[1.05] font-semibold tracking-[-0.03em] text-balance text-white sm:text-5xl lg:text-6xl"
					>
						Billing in 5 minutes.
					</h2>
					<p className="max-w-lg text-base text-balance text-white/85 md:text-lg">
						Free and open source. Your database, your keys.
					</p>
				</div>
				<div className="flex flex-wrap items-center justify-center gap-3">
					<a
						href="/docs"
						// The ember border's inner fill is the page background; here it is a dark ink.
						className="btn-ember inline-flex min-h-11 items-center px-5 text-sm font-medium text-white [--color-fd-background:#16161a] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
					>
						Get started
					</a>
					<a
						href={GITHUB_URL}
						target="_blank"
						rel="noreferrer"
						className="inline-flex min-h-11 items-center rounded-lg border border-white/30 bg-black/45 px-5 text-sm font-medium text-white backdrop-blur-sm transition-colors hover:bg-black/60 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
					>
						View on GitHub
						<span className="sr-only"> (opens in a new tab)</span>
					</a>
				</div>
				<InstallTabs kind="run" surface="light" />
			</div>
		</section>
	);
}
