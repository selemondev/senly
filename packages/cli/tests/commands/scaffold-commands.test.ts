import { describe, expect, it } from "vitest";

import {
	type ScaffoldFramework,
	scaffoldPlan,
} from "../../src/commands/init/scaffold-commands";
import type { PackageManager } from "../../src/core/project";

const argv = (
	framework: ScaffoldFramework,
	pm: PackageManager,
	skipInstall = false,
): string[] => {
	const plan = scaffoldPlan(framework, pm, "my-app", skipInstall);
	if (plan.kind !== "create")
		throw new Error(`${framework} has no create command`);
	return plan.argv;
};

const NUXT_FLAGS = (pm: PackageManager) => [
	"--template",
	"minimal",
	"--packageManager",
	pm,
	"--no-gitInit",
	"--no-modules",
];
const SV_FLAGS = ["--template", "minimal", "--types", "ts", "--no-add-ons"];

describe("scaffoldPlan", () => {
	it.each<[ScaffoldFramework, string[], string[]]>([
		[
			"next",
			["npx", "create-next-app@latest", "my-app"],
			["bun", "create", "next-app@latest", "my-app"],
		],
		[
			"nuxt",
			["npm", "create", "nuxt@latest", "--", "my-app", ...NUXT_FLAGS("npm")],
			["bun", "create", "nuxt@latest", "my-app", ...NUXT_FLAGS("bun")],
		],
		[
			"sveltekit",
			["npx", "sv", "create", "my-app", ...SV_FLAGS, "--install", "npm"],
			["bunx", "sv", "create", "my-app", ...SV_FLAGS, "--install", "bun"],
		],
		[
			"astro",
			["npm", "create", "astro@latest", "my-app"],
			["bun", "create", "astro@latest", "my-app"],
		],
		[
			"react-router",
			["npx", "create-react-router@latest", "my-app"],
			["bun", "create", "react-router@latest", "my-app"],
		],
		[
			"solid-start",
			["npm", "create", "solid@latest", "--", "my-app", "--solidstart"],
			["bun", "create", "solid@latest", "my-app", "--solidstart"],
		],
		[
			"tanstack-start",
			["npx", "@tanstack/cli@latest", "create", "my-app"],
			["bunx", "@tanstack/cli@latest", "create", "my-app"],
		],
		[
			"waku",
			["npm", "create", "waku@latest", "--", "--project-name", "my-app"],
			["bun", "create", "waku@latest", "--project-name", "my-app"],
		],
		[
			"hono",
			["npm", "create", "hono@latest", "my-app"],
			["bun", "create", "hono@latest", "my-app"],
		],
		[
			"nitro",
			["npx", "create-nitro-app", "my-app"],
			["bunx", "create-nitro-app", "my-app"],
		],
	])("%s runs its official create command", (framework, npm, bun) => {
		expect(argv(framework, "npm")).toEqual(npm);
		expect(argv(framework, "bun")).toEqual(bun);
	});

	it("creates Elysia with bun and falls back to minimal elsewhere", () => {
		expect(argv("elysia", "bun")).toEqual([
			"bun",
			"create",
			"elysia@latest",
			"my-app",
			"--template",
			"bun",
		]);
		expect(scaffoldPlan("elysia", "npm", "my-app", false)).toEqual({
			kind: "minimal",
		});
	});

	it.each<ScaffoldFramework>(["express", "node", "bun"])(
		"%s gets a minimal app for every package manager",
		(framework) => {
			for (const pm of ["npm", "pnpm", "yarn", "bun"] as const)
				expect(scaffoldPlan(framework, pm, "my-app", false)).toEqual({
					kind: "minimal",
				});
		},
	);

	it("uses each manager's create form for pnpm and yarn", () => {
		expect(argv("nuxt", "pnpm")).toEqual([
			"pnpm",
			"create",
			"nuxt@latest",
			"my-app",
			...NUXT_FLAGS("pnpm"),
		]);
		expect(argv("nuxt", "yarn")).toEqual([
			"yarn",
			"create",
			"nuxt",
			"my-app",
			...NUXT_FLAGS("yarn"),
		]);
		expect(argv("sveltekit", "pnpm")).toEqual([
			"pnpm",
			"dlx",
			"sv",
			"create",
			"my-app",
			...SV_FLAGS,
			"--install",
			"pnpm",
		]);
	});

	it.each<[ScaffoldFramework, string[]]>([
		["next", ["npx", "create-next-app@latest", "my-app", "--skip-install"]],
		[
			"nuxt",
			[
				"npm",
				"create",
				"nuxt@latest",
				"--",
				"my-app",
				...NUXT_FLAGS("npm"),
				"--no-install",
			],
		],
		[
			"sveltekit",
			["npx", "sv", "create", "my-app", ...SV_FLAGS, "--no-install"],
		],
		[
			"astro",
			["npm", "create", "astro@latest", "--", "my-app", "--no-install"],
		],
		[
			"react-router",
			["npx", "create-react-router@latest", "my-app", "--no-install"],
		],
		[
			"tanstack-start",
			["npx", "@tanstack/cli@latest", "create", "my-app", "--no-install"],
		],
		[
			"waku",
			[
				"npm",
				"create",
				"waku@latest",
				"--",
				"--project-name",
				"my-app",
				"--skip-install",
			],
		],
		["nitro", ["npx", "create-nitro-app", "my-app", "--no-install"]],
	])("%s passes its skip-install flag", (framework, expected) => {
		expect(argv(framework, "npm", true)).toEqual(expected);
	});

	it("leaves scaffolders without a skip-install flag unchanged", () => {
		expect(argv("hono", "npm", true)).toEqual(argv("hono", "npm"));
		expect(argv("solid-start", "npm", true)).toEqual(
			argv("solid-start", "npm"),
		);
	});
});
