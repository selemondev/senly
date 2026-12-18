import type { PackageManager } from "../../../core/project";
import { astroStarter } from "./astro";
import { bunStarter } from "./bun";
import { elysiaStarter } from "./elysia";
import { expressStarter } from "./express";
import { honoStarter } from "./hono";
import { nextStarter } from "./next";
import { nitroStarter } from "./nitro";
import { nodeStarter } from "./node";
import { nuxtStarter } from "./nuxt";
import { reactRouterStarter } from "./react-router";
import { appTitle } from "./shared";
import { solidStartStarter } from "./solid-start";
import { sveltekitStarter } from "./sveltekit";
import { tanstackStartStarter } from "./tanstack-start";
import type { FrameworkStarter, ScaffoldFramework, StarterApp } from "./types";
import { wakuStarter } from "./waku";

export const SCAFFOLD_FRAMEWORKS: readonly ScaffoldFramework[] = [
	"next",
	"nuxt",
	"sveltekit",
	"astro",
	"react-router",
	"solid-start",
	"tanstack-start",
	"waku",
	"express",
	"hono",
	"elysia",
	"nitro",
	"node",
	"bun",
];

export const STARTERS: Record<ScaffoldFramework, FrameworkStarter> = {
	next: nextStarter,
	nuxt: nuxtStarter,
	sveltekit: sveltekitStarter,
	astro: astroStarter,
	"react-router": reactRouterStarter,
	"solid-start": solidStartStarter,
	"tanstack-start": tanstackStartStarter,
	waku: wakuStarter,
	express: expressStarter,
	hono: honoStarter,
	elysia: elysiaStarter,
	nitro: nitroStarter,
	node: nodeStarter,
	bun: bunStarter,
};

const STARTER_GITIGNORE: Record<ScaffoldFramework, readonly string[]> = {
	next: ["node_modules", ".next/", "out/"],
	nuxt: ["node_modules", ".nuxt/", ".output/", "dist/"],
	sveltekit: ["node_modules", ".svelte-kit/", "build/"],
	astro: ["node_modules", ".astro/", "dist/"],
	"react-router": ["node_modules", ".react-router/", "build/"],
	"solid-start": ["node_modules", ".output/", "dist/"],
	"tanstack-start": ["node_modules", ".output/", "dist/"],
	waku: ["node_modules", "dist/"],
	express: ["node_modules", "dist/"],
	hono: ["node_modules", "dist/"],
	elysia: ["node_modules", "dist/"],
	nitro: ["node_modules", ".nitro/", ".output/"],
	node: ["node_modules", "dist/"],
	bun: ["node_modules", "dist/"],
};

export const planStarter = (
	framework: ScaffoldFramework,
	name: string,
	packageManager: PackageManager,
): StarterApp => {
	const starter = STARTERS[framework]({
		name,
		appName: appTitle(name),
		packageManager,
	});
	if (starter.files.some((file) => file.path === ".gitignore")) return starter;
	return {
		...starter,
		files: [
			...starter.files,
			{
				path: ".gitignore",
				content: `${STARTER_GITIGNORE[framework].join("\n")}\n`,
			},
		],
	};
};

export type {
	FrameworkStarter,
	ScaffoldFramework,
	StarterApp,
	StarterContext,
	StarterFile,
} from "./types";
