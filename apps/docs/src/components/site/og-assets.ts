import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
	siBetterauthPath,
	siExpressPath,
	siGithubPath,
	siNextdotjsPath,
	siTanstackPath,
} from "../../lib/brand-paths";
import { iconifyMark, type VectorMark } from "../landing/ecosystem-logos";

export type OgShotId =
	| "hero"
	| "customers"
	| "jobs"
	| "webhooks"
	| "database"
	| "sql"
	| "usage"
	| "reference";

export interface OgBrandBadge {
	src: string;
	label: string;
}

export interface OgFontInput {
	name: string;
	data: Buffer;
	generic?: "sans-serif" | "monospace";
}

export interface OgImageSource {
	src: string;
	data: Buffer;
	cache: "auto";
}

const DOCS_ROOT = fileURLToPath(new URL("../../..", import.meta.url));

function readAsset(relativePath: string): Buffer {
	const direct = resolve(DOCS_ROOT, relativePath);
	if (existsSync(direct)) return readFileSync(direct);
	return readFileSync(resolve(process.cwd(), relativePath));
}

function vectorToBuffer(mark: VectorMark, fill = "#131316"): Buffer {
	const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${mark.viewBox}" fill="${fill}">${mark.body}</svg>`;
	return Buffer.from(svg, "utf8");
}

function pathToBuffer(pathData: string, fill = "#131316"): Buffer {
	return vectorToBuffer(
		{ viewBox: "0 0 24 24", body: `<path d="${pathData}"/>` },
		fill,
	);
}

const SHOT_FILES: Record<OgShotId, string> = {
	hero: "public/studio/shots/hero.webp",
	customers: "public/studio/shots/customers.webp",
	jobs: "public/studio/shots/jobs.webp",
	webhooks: "public/studio/shots/webhooks.webp",
	database: "public/studio/shots/database.webp",
	sql: "public/studio/shots/sql.webp",
	usage: "public/studio/shots/usage.webp",
	reference: "public/studio/shots/reference.webp",
};

const FILE_LOGOS = {
	postgresql: "public/logos/sidebar/postgresql.svg",
	mysql: "public/logos/sidebar/mysql-icon.svg",
	kysely: "public/logos/kysely.svg",
	drizzle: "public/logos/drizzle.svg",
	redis: "public/logos/sidebar/redis.svg",
	upstash: "public/logos/sidebar/upstash-icon.svg",
	sendgrid: "public/logos/sidebar/sendgrid-icon.svg",
	postmark: "public/logos/postmark.svg",
	nodemailer: "public/logos/nodemailer.png",
	mailersend: "public/logos/mailersend.svg",
	"aws-ses": "public/logos/sidebar/aws-ses.svg",
	"aws-s3": "public/logos/sidebar/aws-s3.svg",
	cloudflare: "public/logos/sidebar/cloudflare-icon.svg",
	whatsapp: "public/logos/sidebar/whatsapp-icon.svg",
	telegram: "public/logos/sidebar/telegram.svg",
	discord: "public/logos/sidebar/discord-icon.svg",
	slack: "public/logos/sidebar/slack-icon.svg",
	react: "public/logos/sidebar/react.svg",
	vue: "public/logos/sidebar/vue.svg",
	svelte: "public/logos/sidebar/svelte-icon.svg",
	solana: "public/logos/sidebar/solana.svg",
	evm: "public/logos/sidebar/ethereum-color.svg",
	hono: "public/logos/sidebar/hono.svg",
	nuxt: "public/logos/sidebar/nuxt-icon.svg",
	elysia: "public/logos/elysia.svg",
	"react-router": "public/logos/sidebar/react-router.svg",
	solidstart: "public/logos/sidebar/solidjs-icon.svg",
	nitro: "public/logos/nitro.svg",
	waku: "public/logos/waku.png",
	nodejs: "public/logos/sidebar/nodejs-icon.svg",
	bun: "public/logos/sidebar/bun.svg",
} as const satisfies Record<string, string>;

const URL_BRAND_MAP = new Map<string, OgBrandBadge>([
	["/docs/frameworks/nextjs", { src: "og-logo:nextjs", label: "Next.js" }],
	["/docs/frameworks/hono", { src: "og-logo:hono", label: "Hono" }],
	["/docs/frameworks/nuxt", { src: "og-logo:nuxt", label: "Nuxt" }],
	["/docs/frameworks/sveltekit", { src: "og-logo:svelte", label: "SvelteKit" }],
	["/docs/frameworks/astro", { src: "og-logo:astro", label: "Astro" }],
	["/docs/frameworks/elysia", { src: "og-logo:elysia", label: "Elysia" }],
	["/docs/frameworks/express", { src: "og-logo:express", label: "Express" }],
	[
		"/docs/frameworks/tanstack-start",
		{ src: "og-logo:tanstack", label: "TanStack Start" },
	],
	[
		"/docs/frameworks/react-router",
		{ src: "og-logo:react-router", label: "React Router" },
	],
	["/docs/frameworks/remix", { src: "og-logo:remix", label: "Remix" }],
	[
		"/docs/frameworks/solid-start",
		{ src: "og-logo:solidstart", label: "SolidStart" },
	],
	["/docs/frameworks/nitro", { src: "og-logo:nitro", label: "Nitro" }],
	["/docs/frameworks/waku", { src: "og-logo:waku", label: "Waku" }],
	["/docs/frameworks/node", { src: "og-logo:nodejs", label: "Node.js" }],
	["/docs/frameworks/bun", { src: "og-logo:bun", label: "Bun" }],
	[
		"/docs/database/postgresql",
		{ src: "og-logo:postgresql", label: "PostgreSQL" },
	],
	["/docs/database/mysql", { src: "og-logo:mysql", label: "MySQL" }],
	["/docs/database/kysely", { src: "og-logo:kysely", label: "Kysely" }],
	["/docs/database/drizzle", { src: "og-logo:drizzle", label: "Drizzle" }],
	["/docs/redis", { src: "og-logo:redis", label: "Redis" }],
	["/docs/redis/ioredis", { src: "og-logo:redis", label: "ioredis" }],
	["/docs/redis/upstash", { src: "og-logo:upstash", label: "Upstash" }],
	["/docs/email/resend", { src: "og-logo:resend", label: "Resend" }],
	["/docs/email/sendgrid", { src: "og-logo:sendgrid", label: "SendGrid" }],
	["/docs/email/postmark", { src: "og-logo:postmark", label: "Postmark" }],
	[
		"/docs/email/nodemailer",
		{ src: "og-logo:nodemailer", label: "Nodemailer" },
	],
	[
		"/docs/email/mailersend",
		{ src: "og-logo:mailersend", label: "MailerSend" },
	],
	["/docs/email/aws-ses", { src: "og-logo:aws-ses", label: "Amazon SES" }],
	["/docs/file-storage", { src: "og-logo:aws-s3", label: "S3 storage" }],
	[
		"/docs/plugins/built-in/better-auth",
		{ src: "og-logo:better-auth", label: "Better Auth" },
	],
	[
		"/docs/plugins/built-in/cloudflare-tunnel",
		{ src: "og-logo:cloudflare", label: "Cloudflare" },
	],
	[
		"/docs/plugins/built-in/whatsapp",
		{ src: "og-logo:whatsapp", label: "WhatsApp" },
	],
	[
		"/docs/plugins/built-in/telegram",
		{ src: "og-logo:telegram", label: "Telegram" },
	],
	["/docs/benefits/discord", { src: "og-logo:discord", label: "Discord" }],
	["/docs/benefits/github", { src: "og-logo:github", label: "GitHub" }],
	["/docs/benefits/slack", { src: "og-logo:slack", label: "Slack" }],
	["/docs/senly-ui/react", { src: "og-logo:react", label: "React" }],
	["/docs/senly-ui/vue", { src: "og-logo:vue", label: "Vue" }],
	["/docs/senly-ui/svelte", { src: "og-logo:svelte", label: "Svelte" }],
	["/docs/ui/react", { src: "og-logo:react", label: "React" }],
	["/docs/ui/vue", { src: "og-logo:vue", label: "Vue" }],
	["/docs/ui/svelte", { src: "og-logo:svelte", label: "Svelte" }],
	["/docs/payments/solana", { src: "og-logo:solana", label: "Solana" }],
	["/docs/payments/evm", { src: "og-logo:evm", label: "EVM" }],
	[
		"/docs/schema/guides/postgresql",
		{ src: "og-logo:postgresql", label: "PostgreSQL" },
	],
	["/docs/schema/guides/mysql", { src: "og-logo:mysql", label: "MySQL" }],
	[
		"/docs/schema/guides/from-drizzle",
		{ src: "og-logo:drizzle", label: "Drizzle" },
	],
]);

let cachedFonts: OgFontInput[] | undefined;
let cachedImages: OgImageSource[] | undefined;

export function getOgFonts(): OgFontInput[] {
	if (cachedFonts) return cachedFonts;
	cachedFonts = [
		{
			name: "Geist",
			data: readAsset(
				"node_modules/@fontsource-variable/geist/files/geist-latin-wght-normal.woff2",
			),
			generic: "sans-serif",
		},
		{
			name: "Geist",
			data: readAsset(
				"node_modules/@fontsource-variable/geist/files/geist-latin-ext-wght-normal.woff2",
			),
		},
		{
			name: "Inter",
			data: readAsset(
				"node_modules/@fontsource-variable/inter/files/inter-latin-wght-normal.woff2",
			),
		},
		{
			name: "Inter",
			data: readAsset(
				"node_modules/@fontsource-variable/inter/files/inter-latin-ext-wght-normal.woff2",
			),
		},
		{
			name: "Geist Mono",
			data: readAsset(
				"node_modules/@fontsource-variable/geist-mono/files/geist-mono-latin-wght-normal.woff2",
			),
			generic: "monospace",
		},
		{
			name: "Geist Mono",
			data: readAsset(
				"node_modules/@fontsource-variable/geist-mono/files/geist-mono-latin-ext-wght-normal.woff2",
			),
		},
		{
			name: "Geist Mono",
			data: readAsset(
				"node_modules/@fontsource-variable/geist-mono/files/geist-mono-symbols2-wght-normal.woff2",
			),
		},
	];
	return cachedFonts;
}

export function getOgImages(): OgImageSource[] {
	if (cachedImages) return cachedImages;
	const images: OgImageSource[] = [
		{
			src: "og-bg:terrain-center",
			data: readAsset("public/og/terrain-center.webp"),
			cache: "auto",
		},
		{
			src: "og-bg:terrain-split",
			data: readAsset("public/og/terrain-split.webp"),
			cache: "auto",
		},
	];

	for (const [id, filePath] of Object.entries(SHOT_FILES)) {
		images.push({
			src: `og-shot:${id}`,
			data: readAsset(filePath),
			cache: "auto",
		});
	}

	for (const [id, filePath] of Object.entries(FILE_LOGOS)) {
		images.push({
			src: `og-logo:${id}`,
			data: readAsset(filePath),
			cache: "auto",
		});
	}

	images.push(
		{
			src: "og-logo:nextjs",
			data: pathToBuffer(siNextdotjsPath, "#000000"),
			cache: "auto",
		},
		{
			src: "og-logo:express",
			data: pathToBuffer(siExpressPath, "#000000"),
			cache: "auto",
		},
		{
			src: "og-logo:tanstack",
			data: pathToBuffer(siTanstackPath, "#131316"),
			cache: "auto",
		},
		{
			src: "og-logo:better-auth",
			data: pathToBuffer(siBetterauthPath, "#000000"),
			cache: "auto",
		},
		{
			src: "og-logo:github",
			data: pathToBuffer(siGithubPath, "#181717"),
			cache: "auto",
		},
		{
			src: "og-logo:astro",
			data: vectorToBuffer(iconifyMark("astro-icon"), "#17191e"),
			cache: "auto",
		},
		{
			src: "og-logo:remix",
			data: vectorToBuffer(iconifyMark("remix-icon"), "#121212"),
			cache: "auto",
		},
		{
			src: "og-logo:resend",
			data: vectorToBuffer(iconifyMark("resend-icon"), "#000000"),
			cache: "auto",
		},
	);

	cachedImages = images;
	return cachedImages;
}

export function ogBrandLogoForUrl(url: string): OgBrandBadge | undefined {
	return URL_BRAND_MAP.get(url);
}

export function ogShotForUrl(url: string): OgShotId | undefined {
	if (url === "/docs/studio" || url === "/docs/studio/local-workflow") {
		return "hero";
	}
	if (url.startsWith("/docs/studio/customers")) return "customers";
	if (url.startsWith("/docs/studio/jobs")) return "jobs";
	if (
		url.startsWith("/docs/studio/webhooks") ||
		url.startsWith("/docs/webhooks")
	) {
		return "webhooks";
	}
	if (url.startsWith("/docs/studio/sql")) return "sql";
	if (url.startsWith("/docs/studio/database")) return "database";
	if (
		url.startsWith("/docs/studio/usage") ||
		url === "/docs/metering" ||
		url === "/docs/usage-limits"
	) {
		return "usage";
	}
	if (url.startsWith("/docs/studio/")) return "hero";
	if (url === "/docs/api" || url.startsWith("/docs/api/")) return "reference";
	return undefined;
}

export function ogSiteHost(): string {
	return process.env.SENLY_DOCS_BETA === "1" ? "beta.senly.dev" : "senly.dev";
}
