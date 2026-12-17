import {
	type FrameworkId,
	type PackageManager,
	runCommand,
} from "../../core/project";

export type ScaffoldFramework = Exclude<FrameworkId, "remix">;

export type ScaffoldPlan =
	| { kind: "create"; argv: string[]; docs: string }
	| { kind: "minimal" };

interface Scaffolder {
	docs: string;
	skipInstall?: string;
	only?: PackageManager;
	argv: (pm: PackageManager, name: string, flags: string[]) => string[];
}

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

const SCAFFOLDERS: Record<ScaffoldFramework, Scaffolder | null> = {
	next: {
		docs: "https://nextjs.org/docs/app/getting-started/installation",
		skipInstall: "--skip-install",
		argv: (pm, name, flags) =>
			pm === "npm"
				? ["npx", "create-next-app@latest", name, ...flags]
				: create(pm, "next-app", [name, ...flags]),
	},
	nuxt: {
		docs: "https://nuxt.com/docs/getting-started/installation",
		skipInstall: "--no-install",
		argv: (pm, name, flags) =>
			create(pm, "nuxt", [
				name,
				"--template",
				"minimal",
				"--packageManager",
				pm,
				"--no-gitInit",
				"--no-modules",
				...flags,
			]),
	},
	sveltekit: {
		docs: "https://svelte.dev/docs/kit/creating-a-project",
		skipInstall: "--no-install",
		argv: (pm, name, flags) =>
			runCommand(pm, "sv", [
				"create",
				name,
				"--template",
				"minimal",
				"--types",
				"ts",
				"--no-add-ons",
				...(flags.length === 0 ? ["--install", pm] : flags),
			]),
	},
	astro: {
		docs: "https://docs.astro.build/en/install-and-setup/",
		skipInstall: "--no-install",
		argv: (pm, name, flags) => create(pm, "astro", [name, ...flags]),
	},
	"react-router": {
		docs: "https://reactrouter.com/start/framework/installation",
		skipInstall: "--no-install",
		argv: (pm, name, flags) =>
			pm === "npm"
				? ["npx", "create-react-router@latest", name, ...flags]
				: create(pm, "react-router", [name, ...flags]),
	},
	"solid-start": {
		docs: "https://docs.solidjs.com/solid-start/v2/getting-started",
		argv: (pm, name) => create(pm, "solid", [name, "--solidstart"]),
	},
	"tanstack-start": {
		docs: "https://tanstack.com/start/latest/docs/framework/react/getting-started",
		skipInstall: "--no-install",
		argv: (pm, name, flags) =>
			runCommand(pm, "@tanstack/cli@latest", ["create", name, ...flags]),
	},
	waku: {
		docs: "https://waku.gg/guides/quick-start",
		skipInstall: "--skip-install",
		argv: (pm, name, flags) =>
			create(pm, "waku", ["--project-name", name, ...flags]),
	},
	hono: {
		docs: "https://hono.dev/docs/getting-started/basic",
		argv: (pm, name) => create(pm, "hono", [name]),
	},
	elysia: {
		docs: "https://elysiajs.com/quick-start",
		only: "bun",
		argv: (pm, name) => create(pm, "elysia", [name, "--template", "bun"]),
	},
	nitro: {
		docs: "https://nitro.build/docs/quick-start",
		skipInstall: "--no-install",
		argv: (pm, name, flags) =>
			runCommand(pm, "create-nitro-app", [name, ...flags]),
	},
	express: null,
	node: null,
	bun: null,
};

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
