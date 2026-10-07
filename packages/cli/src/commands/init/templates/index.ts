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

/** The port each framework's dev server (or the server file init writes) listens on by default. */
export const DEV_PORTS: Record<FrameworkId, number> = {
	next: 3000,
	nuxt: 3000,
	sveltekit: 5173,
	astro: 4321,
	"react-router": 5173,
	remix: 5173,
	"solid-start": 3000,
	"tanstack-start": 3000,
	waku: 3000,
	express: 3000,
	hono: 3000,
	elysia: 3000,
	nitro: 3000,
	node: 3000,
	bun: 3000,
	deno: 8000,
};
