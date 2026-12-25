import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { siModelcontextprotocol, siMqtt, siSolana } from "simple-icons";

import { MPESA_LOGO } from "../../../packages/billing-core/src/networks";
import {
	STABLECOIN_ASSET_LOGOS,
	STABLECOIN_NETWORK_LOGOS,
} from "../../../packages/billing-core/src/stablecoin-networks";
import { siBetterauthPath } from "../src/lib/brand-paths";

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
	"opentelemetry-icon",
	"openapi-icon",
	"typescript-icon",
	"github-icon",
	"resend-icon",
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

for (const [name, path, color] of [
	["solana", siSolana.path, siSolana.hex],
	["mqtt", siMqtt.path, siMqtt.hex],
	["mcp", siModelcontextprotocol.path, siModelcontextprotocol.hex],
	["better-auth", siBetterauthPath, "000000"],
] as const) {
	writeFileSync(
		join(outDir, `${name}.svg`),
		`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path fill="#${color}" d="${path}"/></svg>\n`,
	);
}

const { tron, base, arbitrum, optimism, polygon } = STABLECOIN_NETWORK_LOGOS;
for (const [name, logo] of Object.entries({
	tron,
	base,
	arbitrum,
	optimism,
	polygon,
	mpesa: MPESA_LOGO,
	...STABLECOIN_ASSET_LOGOS,
})) {
	const svg = createElement(
		"svg",
		{ xmlns: "http://www.w3.org/2000/svg", viewBox: logo.viewBox },
		...logo.paths.map((path) => createElement("path", path)),
	);
	writeFileSync(
		join(outDir, `${name.toLowerCase()}.svg`),
		renderToStaticMarkup(svg),
	);
}
