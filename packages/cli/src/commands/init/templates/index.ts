import type { FrameworkId } from "../../../core/project";
import { astro } from "./astro";
import { bun } from "./bun";
import { deno } from "./deno";
import { elysia } from "./elysia";
import { express } from "./express";
import { hono } from "./hono";
import { next } from "./next";
import { nitro } from "./nitro";
import { node } from "./node";
import { nuxt } from "./nuxt";
import { reactRouter } from "./react-router";
import { remix } from "./remix";
import { solidStart } from "./solid-start";
import { sveltekit } from "./sveltekit";
import { tanstackStart } from "./tanstack-start";
import type { FrameworkTemplate } from "./types";
import { waku } from "./waku";

export const TEMPLATES: Record<FrameworkId, FrameworkTemplate> = {
	next,
	nuxt,
	sveltekit,
	astro,
	"react-router": reactRouter,
	remix,
	"solid-start": solidStart,
	"tanstack-start": tanstackStart,
	waku,
	express,
	hono,
	elysia,
	nitro,
	node,
	bun,
	deno,
};

export const FRAMEWORK_LABELS: Record<FrameworkId, string> = {
	next: "Next.js",
	nuxt: "Nuxt",
	sveltekit: "SvelteKit",
	astro: "Astro",
	"react-router": "React Router",
	remix: "Remix",
	"solid-start": "SolidStart",
	"tanstack-start": "TanStack Start",
	waku: "Waku",
	express: "Express",
	hono: "Hono",
	elysia: "Elysia",
	nitro: "Nitro",
	node: "Node.js",
	bun: "Bun",
	deno: "Deno",
};
