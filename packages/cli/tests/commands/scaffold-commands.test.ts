import { describe, expect, it } from "vitest";

import { scaffoldPlan } from "../../src/commands/init/scaffold-commands";
import type { FrameworkId, PackageManager } from "../../src/core/project";

const argv = (framework: FrameworkId, pm: PackageManager): string[] => {
	const plan = scaffoldPlan(framework, pm, "my-app");
	if (plan.kind !== "create")
		throw new Error(`${framework} has no create command`);
	return plan.argv;
};

describe("scaffoldPlan", () => {
	it.each<[FrameworkId, string[], string[]]>([
		[
			"next",
			["npx", "create-next-app@latest", "my-app"],
			["bun", "create", "next-app@latest", "my-app"],
		],
		[
			"nuxt",
			["npm", "create", "nuxt@latest", "my-app"],
			["bun", "create", "nuxt@latest", "my-app"],
		],
		[
			"sveltekit",
			["npx", "sv", "create", "my-app"],
			["bunx", "sv", "create", "my-app"],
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
			"remix",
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
		]);
		expect(scaffoldPlan("elysia", "npm", "my-app")).toEqual({
			kind: "minimal",
		});
	});

	it.each<FrameworkId>(["express", "node", "bun", "deno"])(
		"%s gets a minimal app for every package manager",
		(framework) => {
			for (const pm of ["npm", "pnpm", "yarn", "bun"] as const)
				expect(scaffoldPlan(framework, pm, "my-app")).toEqual({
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
		]);
		expect(argv("nuxt", "yarn")).toEqual(["yarn", "create", "nuxt", "my-app"]);
		expect(argv("waku", "pnpm")).toEqual([
			"pnpm",
			"create",
			"waku@latest",
			"--project-name",
			"my-app",
		]);
		expect(argv("sveltekit", "pnpm")).toEqual([
			"pnpm",
			"dlx",
			"sv",
			"create",
			"my-app",
		]);
	});
});
