import {
	type FrameworkId,
	type PackageManager,
	runCommand,
} from "../../core/project";

/** How to create a new app: the framework's own scaffolder, or a minimal package.json we write ourselves. */
export type ScaffoldPlan =
	| { kind: "create"; argv: string[]; docs: string }
	| { kind: "minimal" };

/**
 * `npm create x`, `pnpm create x`, `yarn create x` or `bun create x`, each of which runs the
 * `create-x` package. npm, pnpm and bun pin `@latest` so a cached older scaffolder never runs;
 * `yarn create` always fetches. npm needs `--` before flags or it swallows them itself.
 */
const create = (
	pm: PackageManager,
	initializer: string,
	args: string[],
): string[] => {
	if (pm === "yarn") return ["yarn", "create", initializer, ...args];
	const pinned = `${initializer}@latest`;
	if (pm === "npm") {
		const passthrough = args.some((arg) => arg.startsWith("-"))
			? ["--", ...args]
			: args;
		return ["npm", "create", pinned, ...passthrough];
	}
	return [pm, "create", pinned, ...args];
};

type Recipe = (pm: PackageManager, name: string) => ScaffoldPlan;

const make =
	(
		docs: string,
		argv: (pm: PackageManager, name: string) => string[],
	): Recipe =>
	(pm, name) => ({ kind: "create", argv: argv(pm, name), docs });

const minimal: Recipe = () => ({ kind: "minimal" });

// Commands checked against each framework's own docs on 2026-10-06.
const RECIPES: Record<FrameworkId, Recipe> = {
	next: make(
		"https://nextjs.org/docs/app/getting-started/installation",
		(pm, name) =>
			pm === "npm"
				? ["npx", "create-next-app@latest", name]
				: create(pm, "next-app", [name]),
	),
	nuxt: make("https://nuxt.com/docs/getting-started/installation", (pm, name) =>
		create(pm, "nuxt", [name]),
	),
	sveltekit: make(
		"https://svelte.dev/docs/kit/creating-a-project",
		(pm, name) => runCommand(pm, "sv", ["create", name]),
	),
	astro: make("https://docs.astro.build/en/install-and-setup/", (pm, name) =>
		create(pm, "astro", [name]),
	),
	"react-router": make(
		"https://reactrouter.com/start/framework/installation",
		(pm, name) =>
			pm === "npm"
				? ["npx", "create-react-router@latest", name]
				: create(pm, "react-router", [name]),
	),
	// Remix v2's docs send new projects to React Router v7, the same framework renamed.
	remix: make("https://v2.remix.run/docs/other-api/create-remix", (pm, name) =>
		pm === "npm"
			? ["npx", "create-react-router@latest", name]
			: create(pm, "react-router", [name]),
	),
	// `--solidstart` skips create-solid's project-type question, which also offers plain Solid.
	"solid-start": make(
		"https://docs.solidjs.com/solid-start/v2/getting-started",
		(pm, name) => create(pm, "solid", [name, "--solidstart"]),
	),
	"tanstack-start": make(
		"https://tanstack.com/start/latest/docs/framework/react/getting-started",
		(pm, name) => runCommand(pm, "@tanstack/cli@latest", ["create", name]),
	),
	// create-waku takes the folder only as `--project-name`, never positionally.
	waku: make("https://waku.gg/guides/quick-start", (pm, name) =>
		create(pm, "waku", ["--project-name", name]),
	),
	hono: make("https://hono.dev/docs/getting-started/basic", (pm, name) =>
		create(pm, "hono", [name]),
	),
	// Elysia documents a scaffolder for Bun only; on Node its docs install the packages by hand.
	elysia: (pm, name) =>
		pm === "bun"
			? {
					kind: "create",
					argv: create("bun", "elysia", [name]),
					docs: "https://elysiajs.com/quick-start",
				}
			: { kind: "minimal" },
	nitro: make("https://nitro.build/docs/quick-start", (pm, name) =>
		runCommand(pm, "create-nitro-app", [name]),
	),
	// Express's install guide is `npm init` plus `npm install express`; express-generator is not recommended for v5.
	express: minimal,
	node: minimal,
	// `bun init` and `deno init` write a placeholder index.ts/main.ts, which init can only patch by hand,
	// so a bare manifest lets init write a working server entry instead.
	bun: minimal,
	deno: minimal,
};

/** The command that creates `name` in the current folder with the framework's official scaffolder, or minimal when it has none. */
export const scaffoldPlan = (
	framework: FrameworkId,
	pm: PackageManager,
	name: string,
): ScaffoldPlan => RECIPES[framework](pm, name);
