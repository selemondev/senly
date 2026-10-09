import {
	type FrameworkId,
	type PackageManager,
	runCommand,
} from "../../core/project";

/** Frameworks init can create a new app for; Remix's own docs send new apps to React Router. */
export type ScaffoldFramework = Exclude<FrameworkId, "remix">;

/** How to create a new app: the framework's own scaffolder, or a minimal package.json we write ourselves. */
export type ScaffoldPlan =
	| { kind: "create"; argv: string[]; docs: string }
	| { kind: "minimal" };

interface Scaffolder {
	docs: string;
	/** The scaffolder's own flag for skipping the dependency install, when it has one. */
	skipInstall?: string;
	/** Set when the framework documents its scaffolder for this package manager only. */
	only?: PackageManager;
	argv: (pm: PackageManager, name: string, flags: string[]) => string[];
}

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

// Commands and skip-install flags checked against each scaffolder's docs or source on 2026-10-06.
// null means the framework has no official scaffolder, so init writes a minimal app itself.
const SCAFFOLDERS: Record<ScaffoldFramework, Scaffolder | null> = {
	// --skip-install: https://nextjs.org/docs/app/api-reference/cli/create-next-app
	next: {
		docs: "https://nextjs.org/docs/app/getting-started/installation",
		skipInstall: "--skip-install",
		argv: (pm, name, flags) =>
			pm === "npm"
				? ["npx", "create-next-app@latest", name, ...flags]
				: create(pm, "next-app", [name, ...flags]),
	},
	// --no-install: https://github.com/nuxt/cli/blob/main/docs/init.md
	nuxt: {
		docs: "https://nuxt.com/docs/getting-started/installation",
		skipInstall: "--no-install",
		argv: (pm, name, flags) => create(pm, "nuxt", [name, ...flags]),
	},
	// --no-install: https://svelte.dev/docs/cli/sv-create
	sveltekit: {
		docs: "https://svelte.dev/docs/kit/creating-a-project",
		skipInstall: "--no-install",
		argv: (pm, name, flags) => runCommand(pm, "sv", ["create", name, ...flags]),
	},
	// --no-install: https://github.com/withastro/astro/blob/main/packages/create-astro/README.md
	astro: {
		docs: "https://docs.astro.build/en/install-and-setup/",
		skipInstall: "--no-install",
		argv: (pm, name, flags) => create(pm, "astro", [name, ...flags]),
	},
	// --no-install: https://github.com/remix-run/react-router/blob/main/packages/create-react-router/index.ts
	"react-router": {
		docs: "https://reactrouter.com/start/framework/installation",
		skipInstall: "--no-install",
		argv: (pm, name, flags) =>
			pm === "npm"
				? ["npx", "create-react-router@latest", name, ...flags]
				: create(pm, "react-router", [name, ...flags]),
	},
	// create-solid never installs. `--solidstart` skips its project-type question, which also offers plain Solid.
	"solid-start": {
		docs: "https://docs.solidjs.com/solid-start/v2/getting-started",
		argv: (pm, name) => create(pm, "solid", [name, "--solidstart"]),
	},
	// --no-install: https://tanstack.com/cli/latest/docs/cli-reference
	"tanstack-start": {
		docs: "https://tanstack.com/start/latest/docs/framework/react/getting-started",
		skipInstall: "--no-install",
		argv: (pm, name, flags) =>
			runCommand(pm, "@tanstack/cli@latest", ["create", name, ...flags]),
	},
	// create-waku takes the folder only as `--project-name`, never positionally.
	// --skip-install: https://github.com/wakujs/waku/blob/main/packages/create-waku/src/index.ts
	waku: {
		docs: "https://waku.gg/guides/quick-start",
		skipInstall: "--skip-install",
		argv: (pm, name, flags) =>
			create(pm, "waku", ["--project-name", name, ...flags]),
	},
	// create-hono has `--install` but no way to decline it, so it asks.
	hono: {
		docs: "https://hono.dev/docs/getting-started/basic",
		argv: (pm, name) => create(pm, "hono", [name]),
	},
	// Elysia documents `bun create elysia` only; on Node its docs install the packages by hand.
	// create-elysia ignores the folder name unless `--template` is passed, and it never installs.
	elysia: {
		docs: "https://elysiajs.com/quick-start",
		only: "bun",
		argv: (pm, name) => create(pm, "elysia", [name, "--template", "bun"]),
	},
	// --no-install: https://github.com/nitrojs/create-nitro-app/blob/main/src/cli.ts
	nitro: {
		docs: "https://nitro.build/docs/quick-start",
		skipInstall: "--no-install",
		argv: (pm, name, flags) =>
			runCommand(pm, "create-nitro-app", [name, ...flags]),
	},
	// Express's install guide is `npm init` plus `npm install express`; express-generator is not recommended for v5.
	express: null,
	node: null,
	// `bun init` and `deno init` write a placeholder index.ts/main.ts, which init can only patch by hand,
	// so a bare manifest lets init write a working server entry instead.
	bun: null,
	deno: null,
};

/**
 * The command that creates `name` in the current folder with the framework's official scaffolder,
 * or minimal when it has none. `skipInstall` adds the scaffolder's skip flag where it has one.
 */
export const scaffoldPlan = (
	framework: ScaffoldFramework,
	pm: PackageManager,
	name: string,
	skipInstall: boolean,
): ScaffoldPlan => {
	const scaffolder = SCAFFOLDERS[framework];
	if (!scaffolder || (scaffolder.only && scaffolder.only !== pm))
		return { kind: "minimal" };
	const flags =
		skipInstall && scaffolder.skipInstall ? [scaffolder.skipInstall] : [];
	return {
		kind: "create",
		argv: scaffolder.argv(pm, name, flags),
		docs: scaffolder.docs,
	};
};
