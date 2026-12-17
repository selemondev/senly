import { HeroBackdrop, HeroCorners } from "@/components/landing/hero-backdrop";
import { HeroEnd } from "@/components/landing/hero-end";
import { CommandChip } from "@/components/landing/kit";
import {
	highlightCommand,
	type HighlightedCommand,
} from "@/components/landing/kit/highlight";
import {
	installCommand,
	type PackageManager,
} from "@/components/landing/kit/install-command";
import { SchemaPlayground } from "@/components/schema/playground/playground";
import { ArrowLink } from "@/components/studio/window";

export const SCHEMA_PACKAGE = "@senlys/schema@next";
export const SCHEMA_DOCS_URL = "/docs/schema/quickstart";
export const SCHEMA_LEDE =
	"Schema turns TypeScript table definitions into PostgreSQL and MySQL tables, migrations and row types.";

export async function highlightSchemaInstall(): Promise<
	Record<PackageManager, HighlightedCommand>
> {
	const highlight = async (
		manager: PackageManager,
	): Promise<HighlightedCommand> => {
		const text = installCommand(manager, SCHEMA_PACKAGE);
		return { text, tokens: await highlightCommand(text) };
	};
	const [npm, pnpm, yarn, bun] = await Promise.all([
		highlight("npm"),
		highlight("pnpm"),
		highlight("yarn"),
		highlight("bun"),
	]);
	return { npm, pnpm, yarn, bun };
}

export async function SchemaHero() {
	const commands = await highlightSchemaInstall();
	return (
		<section
			id="hero"
			aria-labelledby="hero-title"
			className="relative isolate -mt-6 ml-[calc(50%-50cqw)] w-[100cqw] overflow-hidden pb-12 sm:pb-20"
		>
			<HeroBackdrop />
			<div className="relative px-5 pt-16 pb-12 sm:px-10 sm:pt-24 sm:pb-16 lg:pt-28">
				<div className="mx-auto flex max-w-4xl flex-col items-center gap-8 text-center">
					<div className="relative flex flex-col items-center gap-5">
						<HeroCorners />
						<h1
							id="hero-title"
							className="font-display text-[2.375rem] leading-[1.05] font-semibold tracking-[-0.035em] text-balance text-fd-foreground sm:text-[3.5rem] lg:text-[4rem]"
						>
							One schema for PostgreSQL and MySQL
						</h1>
						<p className="max-w-[38rem] text-base leading-relaxed text-pretty text-fd-muted-foreground sm:text-lg">
							{SCHEMA_LEDE}
						</p>
					</div>
					<div className="flex flex-wrap items-center justify-center gap-3">
						<CommandChip run={commands} label="Copy install command" />
						<ArrowLink href={SCHEMA_DOCS_URL} className="px-2">
							Read the setup guide
						</ArrowLink>
					</div>
				</div>
			</div>

			<div id="playground" className="mx-auto max-w-[82rem] scroll-mt-16 px-4">
				<SchemaPlayground />
			</div>
			<HeroEnd />
		</section>
	);
}
