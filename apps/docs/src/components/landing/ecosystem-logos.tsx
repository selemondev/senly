import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

import mailersendSvg from "../../../public/logos/mailersend.svg?raw";
import postmarkSvg from "../../../public/logos/postmark.svg?raw";
import { siBetterauthPath } from "../../lib/brand-paths";
import { cn } from "./kit/cn";

export type LogoId =
	| "betterAuth"
	| "github"
	| "discord"
	| "slack"
	| "cloudflare"
	| "custom"
	| "resend"
	| "postmark"
	| "sendgrid"
	| "ses"
	| "mailersend"
	| "nodemailer";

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

const USED_ICONIFY_NAMES = [
	"typescript-icon",
	"react",
	"javascript",
	"css-3",
	"html-5",
	"vue",
	"svelte-icon",
	"bash-icon",
	"json",
	"github-icon",
	"discord-icon",
	"slack-icon",
	"cloudflare-icon",
	"resend-icon",
	"sendgrid-icon",
	"aws-ses",
	"nuxt-icon",
	"astro-icon",
	"react-router",
	"remix-icon",
	"solidjs-icon",
	"hono",
	"nodejs-icon",
	"bun",
	"postgresql",
	"mysql-icon",
	"redis",
	"upstash-icon",
	"aws-s3",
	"ethereum-color",
] as const;

export interface VectorMark {
	viewBox: string;
	body: string;
}

const ICONIFY_CACHE: Map<string, VectorMark> = (() => {
	// SAFETY: @iconify-json/logos/icons.json conforms to the Iconify IconSet schema published by the package.
	const fullSet = JSON.parse(
		readFileSync(
			createRequire(import.meta.url).resolve("@iconify-json/logos/icons.json"),
			"utf8",
		),
	) as IconSet;
	const subset = new Map<string, VectorMark>();
	for (const name of USED_ICONIFY_NAMES) {
		const icon = fullSet.icons[name];
		if (!icon) continue;
		subset.set(name, {
			viewBox: `${icon.left ?? 0} ${icon.top ?? 0} ${icon.width ?? fullSet.width} ${icon.height ?? fullSet.height}`,
			body: icon.body,
		});
	}
	return subset;
})();

export function iconifyMark(
	name: string,
	overrides: [string, string][] = [],
): VectorMark {
	let mark = ICONIFY_CACHE.get(name);
	if (!mark) {
		// SAFETY: @iconify-json/logos/icons.json conforms to the Iconify IconSet schema published by the package.
		const fullSet = JSON.parse(
			readFileSync(
				createRequire(import.meta.url).resolve(
					"@iconify-json/logos/icons.json",
				),
				"utf8",
			),
		) as IconSet;
		const icon = fullSet.icons[name];
		if (!icon) throw new Error(`@iconify-json/logos has no "${name}" icon`);
		mark = {
			viewBox: `${icon.left ?? 0} ${icon.top ?? 0} ${icon.width ?? fullSet.width} ${icon.height ?? fullSet.height}`,
			body: icon.body,
		};
		ICONIFY_CACHE.set(name, mark);
	}
	let body = mark.body;
	for (const [from, to] of overrides) body = body.replaceAll(from, to);
	return { viewBox: mark.viewBox, body };
}

export function fileMark(svg: string): VectorMark {
	const match = /<svg\b[^>]*?viewBox="([^"]+)"[^>]*>([\s\S]*)<\/svg>/.exec(svg);
	if (!match?.[1] || match[2] === undefined)
		throw new Error("Logo SVG has no viewBox");
	return {
		viewBox: match[1],
		body: match[2]
			.replace(/<!--[\s\S]*?-->/g, "")
			.replace(/<(title|desc)>[\s\S]*?<\/\1>/g, "")
			.trim(),
	};
}

interface Brand {
	mark: VectorMark | "nodemailer" | "custom";
	palette: string;
}

const BRANDS: Record<LogoId, Brand> = {
	betterAuth: {
		mark: { viewBox: "0 0 24 24", body: `<path d="${siBetterauthPath}"/>` },
		palette: "fg muted",
	},
	github: {
		mark: iconifyMark("github-icon", [['fill="#161614"', ""]]),
		palette: "fg muted",
	},
	discord: { mark: iconifyMark("discord-icon"), palette: "#5865F2" },
	slack: {
		mark: iconifyMark("slack-icon"),
		palette: "#E01E5A #36C5F0 #2EB67D #ECB22E",
	},
	cloudflare: {
		mark: iconifyMark("cloudflare-icon"),
		palette: "#F6821F #FBAD41",
	},
	custom: { mark: "custom", palette: "#ff5800" },
	resend: { mark: iconifyMark("resend-icon"), palette: "fg muted" },
	postmark: { mark: fileMark(postmarkSvg), palette: "#FFDE00 #FFDE00 fg" },
	sendgrid: {
		mark: iconifyMark("sendgrid-icon"),
		palette: "#9DD6E3 #00A9D1 #2191C4 #3F72AB",
	},
	ses: { mark: iconifyMark("aws-ses"), palette: "#BD0816 #DD344C #FF5252" },
	mailersend: {
		mark: fileMark(mailersendSvg),
		palette: "#4E48E0 #1C81C1 #5CC4CD",
	},
	nodemailer: { mark: "nodemailer", palette: "#22B573 #29ABE2 #0F9DCE" },
};

export const LOGO_PALETTES: Record<LogoId, string> = {
	betterAuth: BRANDS.betterAuth.palette,
	github: BRANDS.github.palette,
	discord: BRANDS.discord.palette,
	slack: BRANDS.slack.palette,
	cloudflare: BRANDS.cloudflare.palette,
	custom: BRANDS.custom.palette,
	resend: BRANDS.resend.palette,
	postmark: BRANDS.postmark.palette,
	sendgrid: BRANDS.sendgrid.palette,
	ses: BRANDS.ses.palette,
	mailersend: BRANDS.mailersend.palette,
	nodemailer: BRANDS.nodemailer.palette,
};

const NODEMAILER_SRC = "/logos/nodemailer.png";
const NODEMAILER_VIEWBOX = { width: 512, height: 242 };

const LAYER =
	"absolute inset-0 size-full transition-opacity duration-500 motion-reduce:transition-none";
const COLOUR_LAYER = cn(
	LAYER,
	"[@media(hover:hover)]:opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100",
);
const OUTLINE_LAYER = cn(
	LAYER,
	"opacity-0 text-fd-muted-foreground [@media(hover:hover)]:opacity-100 group-hover:opacity-0 group-focus-visible:opacity-0",
);
const OUTLINE_STROKES =
	"[&_*]:fill-none [&_*]:stroke-current [&_*]:[stroke-width:1px] [&_*]:[vector-effect:non-scaling-stroke]";

function NodemailerMark() {
	const { width, height } = NODEMAILER_VIEWBOX;
	return (
		<>
			<svg
				viewBox={`0 0 ${width} ${height}`}
				data-logo-outline
				className={OUTLINE_LAYER}
			>
				<filter
					id="ecosystem-nodemailer-outline"
					x="-2%"
					y="-2%"
					width="104%"
					height="104%"
					colorInterpolationFilters="sRGB"
				>
					<feMorphology
						in="SourceAlpha"
						operator="erode"
						radius="7"
						result="inner"
					/>
					<feComposite
						in="SourceAlpha"
						in2="inner"
						operator="out"
						result="edge"
					/>
					<feFlood floodColor="currentColor" />
					<feComposite in2="edge" operator="in" />
				</filter>
				<image
					href={NODEMAILER_SRC}
					width={width}
					height={height}
					filter="url(#ecosystem-nodemailer-outline)"
				/>
			</svg>
			<img
				src={NODEMAILER_SRC}
				alt=""
				width={width}
				height={height}
				loading="lazy"
				decoding="async"
				className={cn(COLOUR_LAYER, "object-contain")}
			/>
		</>
	);
}

function CustomMark() {
	return (
		<svg
			viewBox="0 0 24 24"
			fill="none"
			stroke="currentColor"
			strokeWidth="1.25"
			strokeLinecap="round"
			strokeLinejoin="round"
			className="absolute inset-0 size-full text-fd-muted-foreground transition-colors duration-500 group-hover:text-brand-text group-focus-visible:text-brand-text motion-reduce:transition-none [&_*]:[vector-effect:non-scaling-stroke]"
		>
			<rect
				x="3.5"
				y="3.5"
				width="17"
				height="17"
				rx="4"
				strokeDasharray="3 3"
			/>
			<path d="M12 8.5v7M8.5 12h7" />
		</svg>
	);
}

function VectorLayers({ mark }: { mark: VectorMark }) {
	const outlineBody = mark.body
		.replace(/<defs>[\s\S]*?<\/defs>/g, "")
		.replace(/\sid="[^"]*"/g, "");
	return (
		<>
			<svg
				viewBox={mark.viewBox}
				data-logo-outline
				className={cn(OUTLINE_LAYER, OUTLINE_STROKES)}
				dangerouslySetInnerHTML={{ __html: outlineBody }}
			/>
			<svg
				viewBox={mark.viewBox}
				fill="currentColor"
				className={cn(COLOUR_LAYER, "text-fd-foreground")}
				dangerouslySetInnerHTML={{ __html: mark.body }}
			/>
		</>
	);
}

export function EcosystemLogo({
	id,
	className,
}: {
	id: LogoId;
	className?: string;
}) {
	const { mark } = BRANDS[id];
	return (
		<span aria-hidden="true" className={cn("relative block", className)}>
			{mark === "nodemailer" ? (
				<NodemailerMark />
			) : mark === "custom" ? (
				<CustomMark />
			) : (
				<VectorLayers mark={mark} />
			)}
		</span>
	);
}
