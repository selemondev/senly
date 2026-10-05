import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

import { siBetterauth } from "simple-icons";

import mailersendSvg from "../../../public/logos/mailersend.svg?raw";
import postmarkSvg from "../../../public/logos/postmark.svg?raw";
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

// Read from disk at render time so the 7 MB icon set never enters a bundle.
// SAFETY: icons.json follows Iconify's IconifyJSON format; missing names throw in iconifyMark.
const ICONIFY_LOGOS = JSON.parse(
	readFileSync(
		createRequire(import.meta.url).resolve("@iconify-json/logos/icons.json"),
		"utf8",
	),
) as IconSet;

export interface VectorMark {
	viewBox: string;
	body: string;
}

export function iconifyMark(
	name: string,
	overrides: [string, string][] = [],
): VectorMark {
	const icon = ICONIFY_LOGOS.icons[name];
	if (!icon) throw new Error(`@iconify-json/logos has no "${name}" icon`);
	let body = icon.body;
	for (const [from, to] of overrides) body = body.replaceAll(from, to);
	return {
		viewBox: `${icon.left ?? 0} ${icon.top ?? 0} ${icon.width ?? ICONIFY_LOGOS.width} ${icon.height ?? ICONIFY_LOGOS.height}`,
		body,
	};
}

/** Inner markup and viewBox of a downloaded brand SVG, minus metadata. */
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

/** `fg` and `muted` resolve to the band's text colours, for marks that are black or white. */
interface Brand {
	mark: VectorMark | "nodemailer" | "custom";
	palette: string;
}

const BRANDS: Record<LogoId, Brand> = {
	betterAuth: {
		mark: { viewBox: "0 0 24 24", body: `<path d="${siBetterauth.path}"/>` },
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

// SAFETY: BRANDS is a Record<LogoId, Brand>, so its entries cover exactly the LogoId keys.
export const LOGO_PALETTES = Object.fromEntries(
	Object.entries(BRANDS).map(([id, brand]) => [id, brand.palette]),
) as Record<LogoId, string>;

// Nodemailer only publishes a raster logo, so its rest outline is traced from the alpha channel.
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

/** Dashed plus glyph for third-party plugins; it has no colour state to swap to. */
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
	// The outline copy drops ids and gradient defs so the colour copy keeps the only ones in the page.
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

/** Grey outline at rest that crossfades to the full-colour mark while its `group` tile is hovered or focused. */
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
