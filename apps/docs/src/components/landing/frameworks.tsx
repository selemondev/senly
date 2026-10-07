import { siDeno, siExpress, siNextdotjs, siTanstack } from "simple-icons";

import elysiaSvg from "../../../public/logos/elysia.svg?raw";
import nitroSvg from "../../../public/logos/nitro.svg?raw";
import { fileMark, iconifyMark, type VectorMark } from "./ecosystem-logos";
import { FRAMEWORK_FILES } from "./frameworks-snippets";
import { FrameworksStage, type Framework } from "./frameworks-stage";
import { highlightCode, Section } from "./kit";

type FrameworkSource = Omit<Framework, "files" | "id"> & {
	id: keyof typeof FRAMEWORK_FILES;
};

interface FrameworkGroup {
	label: string;
	frameworks: FrameworkSource[];
}

function simpleIcon(icon: { path: string }): VectorMark {
	return { viewBox: "0 0 24 24", body: `<path d="${icon.path}"/>` };
}

const GROUPS: FrameworkGroup[] = [
	{
		label: "Full-stack frameworks",
		frameworks: [
			{
				id: "nextjs",
				name: "Next.js",
				mark: simpleIcon(siNextdotjs),
			},
			{
				id: "nuxt",
				name: "Nuxt",
				mark: iconifyMark("nuxt-icon"),
			},
			{
				id: "sveltekit",
				name: "SvelteKit",
				mark: iconifyMark("svelte-icon"),
			},
			{
				id: "astro",
				name: "Astro",
				mark: iconifyMark("astro-icon", [
					['fill="#17191e"', 'fill="currentColor"'],
				]),
			},
			{
				id: "react-router",
				name: "React Router",
				mark: iconifyMark("react-router"),
			},
			{
				id: "remix",
				name: "Remix",
				mark: iconifyMark("remix-icon", [['fill="#121212"', ""]]),
			},
			{
				id: "solidstart",
				name: "SolidStart",
				mark: iconifyMark("solidjs-icon"),
			},
			{
				id: "tanstack-start",
				name: "TanStack Start",
				mark: simpleIcon(siTanstack),
			},
			{
				id: "waku",
				name: "Waku",
				// The favicon from Waku's own templates (wakujs/waku, MIT); the project has no vector icon.
				mark: { src: "/logos/waku.png" },
			},
		],
	},
	{
		label: "Backend frameworks",
		frameworks: [
			{
				id: "express",
				name: "Express",
				mark: simpleIcon(siExpress),
			},
			{
				id: "hono",
				name: "Hono",
				mark: iconifyMark("hono"),
			},
			{
				id: "elysia",
				name: "Elysia",
				mark: fileMark(elysiaSvg),
			},
			{
				id: "nitro",
				name: "Nitro",
				mark: fileMark(nitroSvg),
			},
		],
	},
	{
		label: "Runtimes",
		frameworks: [
			{
				id: "nodejs",
				name: "Node.js",
				mark: iconifyMark("nodejs-icon"),
			},
			{
				id: "bun",
				name: "Bun",
				mark: iconifyMark("bun"),
			},
			{
				id: "deno",
				name: "Deno",
				mark: simpleIcon(siDeno),
			},
		],
	},
];

export async function Frameworks() {
	const groups = await Promise.all(
		GROUPS.map(async ({ label, frameworks }) => ({
			label,
			frameworks: await Promise.all(
				frameworks.map(async (framework) => ({
					...framework,
					files: await Promise.all(
						FRAMEWORK_FILES[framework.id].map(async ({ name, code }) => ({
							name,
							html: await highlightCode(code, "ts"),
						})),
					),
				})),
			),
		})),
	);
	return (
		<Section
			id="frameworks"
			label="Frameworks"
			title="Mount billing in 16 frameworks"
			lede="The CLI detects your framework and mounts one handler at /api/billing. Pick one to see the code."
			action={{ label: "Read the quickstart", href: "/docs" }}
			align="center"
			wide
		>
			<FrameworksStage groups={groups} />
		</Section>
	);
}
