import elysiaSvg from "../../../public/logos/elysia.svg?raw";
import nitroSvg from "../../../public/logos/nitro.svg?raw";
import {
	siExpressPath,
	siNextdotjsPath,
	siTanstackPath,
} from "../../lib/brand-paths";
import { fileMark, iconifyMark, type VectorMark } from "./ecosystem-logos";
import { FRAMEWORK_FILES } from "./frameworks-snippets";
import { FrameworksStage, type Framework } from "./frameworks-stage";
import { Section } from "./kit";
import { highlightCodeNode } from "./kit/highlight-twoslash";

type FrameworkSource = Omit<Framework, "files" | "id"> & {
	id: keyof typeof FRAMEWORK_FILES;
};

interface FrameworkGroup {
	label: string;
	frameworks: FrameworkSource[];
}

function simpleIcon(path: string): VectorMark {
	return { viewBox: "0 0 24 24", body: `<path d="${path}"/>` };
}

const GROUPS: FrameworkGroup[] = [
	{
		label: "Full-stack frameworks",
		frameworks: [
			{
				id: "nextjs",
				name: "Next.js",
				mark: simpleIcon(siNextdotjsPath),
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
				mark: simpleIcon(siTanstackPath),
			},
			{
				id: "waku",
				name: "Waku",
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
				mark: simpleIcon(siExpressPath),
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
					files:
						framework.id === "nextjs"
							? await Promise.all(
									FRAMEWORK_FILES[framework.id].map(async ({ name, code }) => ({
										name,
										node: await highlightCodeNode(code, "ts"),
									})),
								)
							: FRAMEWORK_FILES[framework.id].map(({ name }) => ({ name })),
				})),
			),
		})),
	);
	return (
		<Section
			id="frameworks"
			label="Frameworks"
			title="Built for the TypeScript stack you already use"
			lede="Mount /api/billing in 15 frameworks and runtimes, from Next.js, Nuxt, and SvelteKit to Hono, Express, and Bun."
			action={{
				label: "Add Senly to your app",
				href: "/docs/cli/init",
			}}
			wide
		>
			<FrameworksStage groups={groups} />
		</Section>
	);
}
