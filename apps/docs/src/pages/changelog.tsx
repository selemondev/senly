import { createHomeLayout } from "fumapress/layouts/home";

import { Timeline } from "@/components/changelog/timeline";
import { description } from "@/components/changelog/updates";
import { HeroEnd } from "@/components/landing/hero-end";
import { HomeContainer } from "@/components/site/home-container";
import { OgImage } from "@/components/site/og-image";

const Layout = createHomeLayout({
	layoutProps: { slots: { container: HomeContainer } },
});

function Waves() {
	return (
		<svg
			aria-hidden="true"
			className="pointer-events-none absolute inset-y-0 right-0 -z-10 h-full w-[55%] text-brand [mask-image:linear-gradient(to_right,transparent,black_38%)] max-md:top-auto max-md:h-24 max-md:w-full"
			viewBox="0 0 800 260"
			preserveAspectRatio="none"
			fill="none"
			stroke="currentColor"
			strokeLinecap="round"
			strokeDasharray="0 6"
		>
			{Array.from({ length: 62 }, (_, index) => {
				const t = index / 61;
				const crest = Math.sin(t * Math.PI);
				return (
					<path
						key={index}
						opacity={0.36 + 0.64 * crest}
						strokeWidth={1.4 + 1.8 * crest}
						d={`M -10 ${140 + 200 * t} C 180 ${-20 + 260 * t} 260 ${310 - 185 * crest} 430 ${160 + 165 * t} S 650 ${-34 + t * 520} 840 ${90 + 105 * t}`}
					/>
				);
			})}
		</svg>
	);
}

export default function ChangelogPage() {
	return (
		<>
			<a
				className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded-md focus:bg-fd-card focus:p-3"
				href="#main"
			>
				Skip to content
			</a>
			<Layout>
				<title>Changelog | Senly</title>
				<meta name="description" content={description} />
				<meta property="og:title" content="Changelog | Senly" />
				<meta property="og:description" content={description} />
				<meta name="twitter:title" content="Changelog | Senly" />
				<meta name="twitter:description" content={description} />
				<div id="main" tabIndex={-1} className="mb-20">
					<header className="relative isolate -mt-6 ml-[calc(50%-50cqw)] w-[100cqw] overflow-hidden border-b border-fd-border px-4 pt-10 pb-28 md:py-14 lg:py-16">
						<Waves />
						<div className="mx-auto max-w-5xl">
							<h1 className="font-display text-5xl leading-none font-semibold tracking-[-0.045em] text-balance md:text-6xl lg:text-7xl">
								Changelog
							</h1>
							<p className="mt-4 max-w-md text-base leading-relaxed text-pretty text-fd-muted-foreground md:text-lg">
								{description}
							</p>
						</div>
					</header>
					<HeroEnd />
					<Timeline />
				</div>
			</Layout>
		</>
	);
}

export const getConfig = async () => ({
	render: "static" as const,
	takumiOptions: {
		node: (
			<OgImage title="Changelog" description={description} path="/changelog" />
		),
	},
});
