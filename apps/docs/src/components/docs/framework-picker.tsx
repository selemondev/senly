import type { ReactNode } from "react";
import { siExpress, siNextdotjs, siTanstack } from "simple-icons";

import elysiaSvg from "../../../public/logos/elysia.svg?raw";
import nitroSvg from "../../../public/logos/nitro.svg?raw";
import {
	fileMark,
	iconifyMark,
	type VectorMark,
} from "../landing/ecosystem-logos";
import { FRAMEWORK_FILES } from "../landing/frameworks-snippets";
import { highlightCodeNode } from "../landing/kit/highlight-twoslash";
import { SENLY_CODE_THEME } from "./code-theme";
import {
	FrameworkMark,
	FrameworkPickerClient,
	type FrameworkPickerItem,
} from "./framework-picker-client";

type FrameworkId = keyof typeof FRAMEWORK_FILES;

interface FrameworkSpec {
	id: FrameworkId;
	slug: string;
	name: string;
	category: string;
	palette: string;
	mark: { viewBox: string; body: string } | { src: string };
}

function simpleIcon(icon: { path: string }): VectorMark {
	return { viewBox: "0 0 24 24", body: `<path d="${icon.path}"/>` };
}

const FRAMEWORKS: FrameworkSpec[] = [
	{
		id: "nextjs",
		slug: "nextjs",
		name: "Next.js",
		category: "Full-stack",
		palette: "#131316,#ff5800,#6366f1",
		mark: simpleIcon(siNextdotjs),
	},
	{
		id: "hono",
		slug: "hono",
		name: "Hono",
		category: "Backend",
		palette: "#ff5800,#fb923c,#f59e0b",
		mark: iconifyMark("hono"),
	},
	{
		id: "nuxt",
		slug: "nuxt",
		name: "Nuxt",
		category: "Full-stack",
		palette: "#00dc82,#10b981,#34d399",
		mark: iconifyMark("nuxt-icon"),
	},
	{
		id: "sveltekit",
		slug: "sveltekit",
		name: "SvelteKit",
		category: "Full-stack",
		palette: "#ff3e00,#ff6b35,#fb923c",
		mark: iconifyMark("svelte-icon"),
	},
	{
		id: "astro",
		slug: "astro",
		name: "Astro",
		category: "Full-stack",
		palette: "#ff5d01,#a855f7,#ec4899",
		mark: iconifyMark("astro-icon", [
			['fill="#17191e"', 'fill="currentColor"'],
		]),
	},
	{
		id: "elysia",
		slug: "elysia",
		name: "Elysia",
		category: "Backend",
		palette: "#38bdf8,#818cf8,#f472b6",
		mark: fileMark(elysiaSvg),
	},
	{
		id: "express",
		slug: "express",
		name: "Express",
		category: "Backend",
		palette: "#131316,#52525b,#ff5800",
		mark: simpleIcon(siExpress),
	},
	{
		id: "tanstack-start",
		slug: "tanstack-start",
		name: "TanStack Start",
		category: "Full-stack",
		palette: "#ef4444,#f59e0b,#10b981",
		mark: simpleIcon(siTanstack),
	},
	{
		id: "react-router",
		slug: "react-router",
		name: "React Router",
		category: "Full-stack",
		palette: "#f44250,#38bdf8,#131316",
		mark: iconifyMark("react-router"),
	},
	{
		id: "remix",
		slug: "remix",
		name: "Remix",
		category: "Full-stack",
		palette: "#3992ff,#6366f1,#131316",
		mark: iconifyMark("remix-icon", [['fill="#121212"', ""]]),
	},
	{
		id: "solidstart",
		slug: "solid-start",
		name: "SolidStart",
		category: "Full-stack",
		palette: "#2c4f7c,#4f88c6,#76b3e1",
		mark: iconifyMark("solidjs-icon"),
	},
	{
		id: "nitro",
		slug: "nitro",
		name: "Nitro",
		category: "Backend",
		palette: "#00dc82,#f59e0b,#38bdf8",
		mark: fileMark(nitroSvg),
	},
	{
		id: "waku",
		slug: "waku",
		name: "Waku",
		category: "Full-stack",
		palette: "#ef4444,#f97316,#131316",
		mark: { src: "/logos/waku.png" },
	},
	{
		id: "nodejs",
		slug: "node",
		name: "Node.js",
		category: "Runtime",
		palette: "#5fa04e,#84cc16,#22c55e",
		mark: iconifyMark("nodejs-icon"),
	},
	{
		id: "bun",
		slug: "bun",
		name: "Bun",
		category: "Runtime",
		palette: "#fbf0df,#f472b6,#f59e0b",
		mark: iconifyMark("bun"),
	},
];

export async function FrameworkPicker() {
	const items: FrameworkPickerItem[] = await Promise.all(
		FRAMEWORKS.map(async (framework) => ({
			...framework,
			files: await Promise.all(
				FRAMEWORK_FILES[framework.id].map(async ({ name, code }) => ({
					name,
					node: await highlightCodeNode(code, "ts", [], SENLY_CODE_THEME),
				})),
			),
		})),
	);

	return <FrameworkPickerClient items={items} />;
}

export const FRAMEWORK_SIDEBAR_MARKS = new Map<string, ReactNode>(
	FRAMEWORKS.map((framework): [string, ReactNode] => [
		`/docs/integrations/${framework.slug}`,
		<FrameworkMark key={framework.slug} mark={framework.mark} />,
	]),
);
