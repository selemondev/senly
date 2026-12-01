import { HeroBackdrop } from "../landing/hero-backdrop";
import { HeroEnd } from "../landing/hero-end";
import { CommandChip, type InstallPackage } from "../landing/kit/client";
import {
	FRAMEWORK_COLORS,
	FRAMEWORK_PACKAGES,
	FRAMEWORKS,
} from "../landing/kit/framework";
import { highlightCommand } from "../landing/kit/highlight";
import {
	installCommand,
	type PackageManager,
} from "../landing/kit/install-command";
import { UI_HERO } from "./copy";
import { HeroStage } from "./hero-stage";

import "./ui-hero.css";

const STEM = "@senly/";

const HERO_PACKAGES: readonly InstallPackage[] = FRAMEWORKS.map(
	(framework) => ({
		name: FRAMEWORK_PACKAGES[framework],
		color: FRAMEWORK_COLORS[framework].light,
	}),
);

export async function UiHero() {
	const [first, second] = UI_HERO.titleLines;
	const stem = (manager: PackageManager) =>
		highlightCommand(installCommand(manager, STEM));
	const [npm, pnpm, yarn, bun] = await Promise.all([
		stem("npm"),
		stem("pnpm"),
		stem("yarn"),
		stem("bun"),
	]);
	const stemTokens = { npm, pnpm, yarn, bun };
	return (
		<section
			id="hero"
			data-playback-scope=""
			aria-labelledby="hero-title"
			className="ui-hero relative isolate -mt-6 ml-[calc(50%-50cqw)] flex w-[100cqw] flex-col gap-12 overflow-hidden pt-16 sm:gap-14 sm:pt-20"
		>
			<HeroBackdrop />
			<div className="mx-auto flex max-w-3xl flex-col items-center gap-5 px-4 text-center">
				<p className="text-sm font-medium text-brand-text">{UI_HERO.label}</p>
				<h1
					id="hero-title"
					className="font-display text-[clamp(2.25rem,7vw,4rem)] leading-[1.05] font-semibold tracking-[-0.035em] text-fd-foreground"
				>
					<span className="block">{first}</span>
					<span className="block">{second}</span>
				</h1>
				<p className="text-base text-pretty text-fd-muted-foreground sm:text-lg">
					{UI_HERO.lede}
				</p>
				<CommandChip
					install={HERO_PACKAGES}
					defaultManager="bun"
					stemTokens={stemTokens}
				/>
			</div>
			<HeroStage />
			<HeroEnd />
		</section>
	);
}
