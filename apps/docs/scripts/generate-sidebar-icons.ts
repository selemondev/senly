import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";

import { siSolana } from "simple-icons";

interface IconSet {
	width: number;
	height: number;
	icons: Record<
		string,
		{
			body: string;
			left?: number;
			top?: number;
			width?: number;
			height?: number;
		}
	>;
}

const COLOR_ICONIFY_SIDEBAR_ICONS = [
	"hono",
	"nuxt-icon",
	"svelte-icon",
	"react-router",
	"solidjs-icon",
	"nodejs-icon",
	"bun",
	"postgresql",
	"mysql-icon",
	"redis",
	"upstash-icon",
	"sendgrid-icon",
	"aws-ses",
	"aws-s3",
	"cloudflare-icon",
	"whatsapp-icon",
	"telegram",
	"discord-icon",
	"slack-icon",
	"react",
	"vue",
	"ethereum-color",
] as const;

const outDir = join(process.cwd(), "public/logos/sidebar");
mkdirSync(outDir, { recursive: true });

// SAFETY: @iconify-json/logos/icons.json conforms to the Iconify IconSet schema published by the package.
const iconSet = JSON.parse(
	readFileSync(
		createRequire(import.meta.url).resolve("@iconify-json/logos/icons.json"),
		"utf8",
	),
) as IconSet;

for (const name of COLOR_ICONIFY_SIDEBAR_ICONS) {
	const icon = iconSet.icons[name];
	if (!icon) throw new Error(`@iconify-json/logos has no "${name}" icon`);
	const viewBox = `${icon.left ?? 0} ${icon.top ?? 0} ${icon.width ?? iconSet.width} ${icon.height ?? iconSet.height}`;
	const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox}">${icon.body}</svg>\n`;
	writeFileSync(join(outDir, `${name}.svg`), svg);
}

writeFileSync(
	join(outDir, "solana.svg"),
	`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path fill="#9945FF" d="${siSolana.path}"/></svg>\n`,
);
