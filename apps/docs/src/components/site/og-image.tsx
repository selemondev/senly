import type { ReactNode } from "react";

import { SITE_HOST } from "../../lib/site";
import { sectionDescriptionOf } from "../docs/sidebar-icons";
import {
	type OgBrandBadge,
	type OgShotId,
	ogBrandLogoForUrl,
	ogShotForUrl,
} from "./og-assets";

export type OgVariant =
	| "home"
	| "showcase"
	| "terminal"
	| "code"
	| "ui"
	| "docs"
	| "error";

export interface OgImageProps {
	title: string;
	description?: string;
	variant?: OgVariant;
	section?: string;
	group?: string;
	path?: string;
	footerNote?: string;
	shot?: OgShotId;
	shotLabel?: string;
	brand?: OgBrandBadge;
	brands?: OgBrandBadge[];
	errorCode?: string;
	cliCommand?: string;
}

const FONT_DISPLAY = "Geist, Inter, sans-serif";
const FONT_BODY = "Inter, Geist, sans-serif";
const FONT_MONO = "Geist Mono, monospace";

const COLOR = {
	canvas: "#09090B",
	ink: "#FAFAFA",
	secondary: "#B8B8C2",
	muted: "#848490",
	brand: "#FF5800",
	brandLight: "#FF7A33",
	frameBg: "#111115",
	frameHeader: "#18181E",
	frameBorder: "rgba(255, 255, 255, 0.13)",
	frameInnerBorder: "rgba(255, 255, 255, 0.08)",
	codeGutter: "#52525E",
	codeText: "#ECECF0",
	codeMuted: "#9898A6",
	codeKeyword: "#FF7A33",
	codeString: "#4ADE80",
	codeFunction: "#60A5FA",
	codeProperty: "#38BDF8",
	codeConstant: "#FBBF24",
	errorBg: "rgba(220, 38, 38, 0.15)",
	errorBorder: "rgba(248, 113, 113, 0.34)",
	errorDot: "#F87171",
	errorText: "#FCA5A5",
	tileBg: "#FFFFFF",
	tileBorder: "rgba(255, 255, 255, 0.2)",
};

const SHOT_LABELS: Record<OgShotId, string> = {
	hero: "Studio · Customers",
	customers: "Studio · Customer detail",
	jobs: "Studio · Queues and jobs",
	webhooks: "Studio · Webhook deliveries",
	database: "Studio · Database tables",
	sql: "Studio · SQL console",
	usage: "Studio · Usage meters",
	reference: "Studio · API reference",
};

const SHOT_CROP: Record<
	OgShotId,
	{ width: number; height: number; left: number; top: number }
> = {
	hero: { width: 820, height: 512, left: -148, top: -6 },
	customers: { width: 800, height: 500, left: -144, top: -4 },
	jobs: { width: 810, height: 506, left: -146, top: -4 },
	webhooks: { width: 820, height: 512, left: -148, top: -4 },
	database: { width: 820, height: 512, left: -148, top: -4 },
	sql: { width: 820, height: 512, left: -148, top: -4 },
	usage: { width: 790, height: 494, left: -140, top: -8 },
	reference: { width: 850, height: 531, left: -184, top: -4 },
};

interface CliLine {
	kind: "cmd" | "ok" | "info" | "accent";
	text: string;
}

interface CliSession {
	title: string;
	lines: CliLine[];
}

function cliLinesFor(command?: string): CliSession {
	const slug = command?.toLowerCase() ?? "";
	if (slug.includes("migrate")) {
		return {
			title: "senly migrate",
			lines: [
				{ kind: "cmd", text: "senly migrate --plan" },
				{ kind: "info", text: "Target: PostgreSQL 17 (public)" },
				{ kind: "ok", text: "0 destructive changes detected" },
				{ kind: "ok", text: "+2 tables, +4 indexes planned" },
				{ kind: "cmd", text: "senly migrate --yes" },
				{ kind: "ok", text: "Applied 6 statements in 42ms" },
				{ kind: "accent", text: "Schema is in sync with database" },
			],
		};
	}
	if (slug.includes("dev")) {
		return {
			title: "senly dev",
			lines: [
				{ kind: "cmd", text: "senly dev" },
				{ kind: "ok", text: "Local EVM chain ready (USDC)" },
				{ kind: "ok", text: "Local Solana validator ready" },
				{ kind: "ok", text: "Studio listening on :4983" },
				{ kind: "cmd", text: "senly dev pay att_019a7c2e" },
				{ kind: "ok", text: "Settled 25.00 USD on local chain" },
				{ kind: "accent", text: "Dispatched payment.succeeded" },
			],
		};
	}
	if (slug.includes("clock")) {
		return {
			title: "senly clock",
			lines: [
				{ kind: "cmd", text: "senly clock create --frozen-time 2026-01-01" },
				{ kind: "ok", text: "Created test clock clk_019a4f1b" },
				{ kind: "cmd", text: "senly clock advance clk_019a4f1b +30d" },
				{ kind: "ok", text: "Renewed 1 active subscription" },
				{ kind: "ok", text: "Finalized invoice INV-1042" },
				{ kind: "accent", text: "Dispatched invoice.paid webhook" },
			],
		};
	}
	if (slug.includes("trigger")) {
		return {
			title: "senly trigger",
			lines: [
				{ kind: "cmd", text: "senly trigger payment.succeeded" },
				{ kind: "info", text: "Signing payload with whsec_..." },
				{ kind: "ok", text: "POST /api/webhooks/senly (200 OK)" },
				{ kind: "info", text: "Response received in 38ms" },
				{ kind: "ok", text: "Event recorded in Studio log" },
				{ kind: "accent", text: "Delivery marked succeeded" },
			],
		};
	}
	if (slug.includes("doctor")) {
		return {
			title: "senly doctor",
			lines: [
				{ kind: "cmd", text: "senly doctor" },
				{ kind: "ok", text: "Database connection (PostgreSQL 17)" },
				{ kind: "ok", text: "Schema migrations up to date" },
				{ kind: "ok", text: "Redis queue connection healthy" },
				{ kind: "ok", text: "Webhook signing secret present" },
				{ kind: "ok", text: "Billing route mounted at /api/billing" },
				{ kind: "accent", text: "All 5 checks passed" },
			],
		};
	}
	return {
		title: "senly",
		lines: [
			{ kind: "cmd", text: "senly init" },
			{ kind: "ok", text: "Created src/lib/billing.ts" },
			{ kind: "ok", text: "Mounted /api/billing routes" },
			{ kind: "cmd", text: "senly migrate --yes" },
			{ kind: "ok", text: "Synced 24 billing tables" },
			{ kind: "cmd", text: "senly dev" },
			{ kind: "accent", text: "Studio and local rails ready" },
		],
	};
}

function clampText(
	text: string | undefined,
	maxChars: number,
): string | undefined {
	if (!text) return undefined;
	const clean = text.replace(/\s+/g, " ").trim();
	if (!clean) return undefined;
	if (clean.length <= maxChars) return clean;
	const sliced = clean.slice(0, maxChars - 1).replace(/\s+\S*$/, "");
	return `${sliced}…`;
}

function displayTitleSize(title: string, compact: boolean): number {
	const len = title.length;
	if (compact) {
		if (len <= 18) return 54;
		if (len <= 32) return 46;
		if (len <= 48) return 40;
		return 34;
	}
	if (len <= 24) return 64;
	if (len <= 42) return 54;
	if (len <= 60) return 44;
	return 38;
}

function formatRoutePath(path?: string): string {
	if (!path || path === "/") return SITE_HOST;
	const normalized = path.startsWith("/") ? path : `/${path}`;
	const full = `${SITE_HOST}${normalized}`;
	if (full.length <= 54) return full;
	return `${full.slice(0, 53)}…`;
}

function SenlyWordmark({ height = 30 }: { height?: number }) {
	const width = Math.round((height * 412) / 102);
	return (
		<svg
			viewBox="195 77 412 102"
			width={width}
			height={height}
			fill="none"
			xmlns="http://www.w3.org/2000/svg"
		>
			<path
				d="M242.502 111.717C244.363 111.627 246.749 111.67 248.642 111.67L258.928 111.67L290.069 111.666L307.961 111.668C311.168 111.669 314.544 111.553 317.709 111.906C318.496 112.139 319.333 112.598 318.971 113.405C318.666 114.056 317.83 114.748 317.168 115.169C308.255 120.838 299.071 126.23 290.057 131.791C287.77 133.202 285.621 134.718 283.04 135.772C282.641 135.97 282.208 136.114 281.755 136.2C280.041 136.529 275.327 136.425 273.322 136.424L258.426 136.422L226.683 136.427C221.463 136.427 216.218 136.436 210.997 136.419C209.804 136.369 208.465 136.394 207.405 135.89C206.416 135.419 206.847 134.353 207.472 133.789C209.499 131.962 212.021 130.367 214.362 128.824L220.683 124.6L232.951 116.43C236.026 114.418 238.509 112.179 242.502 111.717Z"
				fill="#FF5800"
			/>
			<path
				d="M237.351 140.421C238.386 140.353 239.861 140.385 240.921 140.385L247.051 140.388L266.241 140.387L294.062 140.386C299.059 140.386 304.09 140.358 309.085 140.424C310.055 140.436 310.785 140.505 311.699 140.77C312.906 142.043 312.22 142.576 310.909 143.536C308.628 145.207 305.933 146.77 303.503 148.263L293.654 154.322L284.275 160.111C282.227 161.373 278.342 163.984 276.091 164.662C273.764 165.4 269.237 165.147 266.639 165.142L251.409 165.139H220.534L210.739 165.146C208.654 165.147 206.517 165.167 204.461 165.094C203.606 165.064 201.423 164.665 201.436 163.843C201.446 163.188 201.83 162.53 202.357 162.079C205.01 159.811 208.222 158.014 211.151 156.007C215.999 152.627 220.901 149.302 225.857 146.034C228.092 144.532 230.399 142.785 232.776 141.489C234.198 140.715 235.694 140.51 237.351 140.421Z"
				fill="#FF5800"
			/>
			<path
				d="M246.696 83H319.454C320.052 83.2395 321.748 83.8843 321.252 84.6197C320.029 86.4335 317.467 87.7259 315.527 88.9806C310.702 92.1015 305.794 95.1498 300.92 98.2204L293.455 102.943C291.147 104.421 288.66 106.095 286.098 107.241C285.419 107.544 283.234 107.698 282.412 107.714C278.193 107.801 273.933 107.759 269.709 107.757L248.263 107.756L229.589 107.757C226.771 107.76 215.668 108.016 213.725 107.43C213.359 107.319 213.031 107.144 212.868 106.837C212.696 106.514 212.757 106.138 212.904 105.818C213.17 105.234 213.709 104.738 214.241 104.31C216.829 102.227 219.699 100.336 222.484 98.4379L232.208 91.7935C234.33 90.3504 236.332 88.7317 238.537 87.3294C240.805 85.8878 242.776 84.1673 245.54 83.3322C245.916 83.2183 246.276 83.1661 246.636 83.0242L246.696 83Z"
				fill="#FF5800"
			/>
			<path
				d="M372.08 160.536C366.192 160.536 361.136 159.544 356.912 157.56C352.688 155.576 349.392 152.792 347.024 149.208C344.656 145.624 343.312 141.4 342.992 136.536L357.68 135.864C358.064 138.552 358.832 140.856 359.984 142.776C361.2 144.632 362.8 146.04 364.784 147C366.832 147.96 369.328 148.44 372.272 148.44C374.704 148.44 376.752 148.152 378.416 147.576C380.144 147 381.456 146.136 382.352 144.984C383.248 143.768 383.696 142.296 383.696 140.568C383.696 138.968 383.312 137.592 382.544 136.44C381.776 135.224 380.304 134.136 378.128 133.176C375.952 132.152 372.752 131.16 368.528 130.2C362.704 128.856 358 127.352 354.416 125.688C350.896 124.024 348.336 121.944 346.736 119.448C345.136 116.888 344.336 113.688 344.336 109.848C344.336 105.752 345.328 102.168 347.312 99.096C349.36 96.024 352.304 93.624 356.144 91.896C359.984 90.168 364.56 89.304 369.872 89.304C375.504 89.304 380.272 90.296 384.176 92.28C388.08 94.264 391.12 96.984 393.296 100.44C395.536 103.896 396.88 107.864 397.328 112.344L382.736 113.112C382.544 110.744 381.904 108.696 380.816 106.968C379.728 105.176 378.256 103.8 376.4 102.84C374.544 101.88 372.304 101.4 369.68 101.4C366.352 101.4 363.728 102.136 361.808 103.608C359.952 105.08 359.024 107 359.024 109.368C359.024 111.032 359.44 112.44 360.272 113.592C361.168 114.68 362.608 115.64 364.592 116.472C366.64 117.304 369.52 118.104 373.232 118.872C379.568 120.152 384.56 121.784 388.208 123.768C391.92 125.688 394.544 127.992 396.08 130.68C397.616 133.368 398.384 136.44 398.384 139.896C398.384 144.12 397.296 147.8 395.12 150.936C393.008 154.008 389.968 156.376 386 158.04C382.096 159.704 377.456 160.536 372.08 160.536ZM433.472 160.152C428.224 160.152 423.648 159.064 419.744 156.888C415.904 154.648 412.896 151.512 410.72 147.48C408.608 143.448 407.552 138.712 407.552 133.272C407.552 127.832 408.608 123.128 410.72 119.16C412.896 115.128 415.904 111.992 419.744 109.752C423.584 107.512 428.128 106.392 433.376 106.392C438.496 106.392 442.944 107.512 446.72 109.752C450.496 111.992 453.408 115.192 455.456 119.352C457.568 123.512 458.624 128.472 458.624 134.232V137.112H422.432C422.624 141.208 423.712 144.248 425.696 146.232C427.744 148.216 430.432 149.208 433.76 149.208C436.192 149.208 438.208 148.696 439.808 147.672C441.472 146.648 442.656 145.08 443.36 142.968L457.856 143.832C456.512 148.952 453.664 152.952 449.312 155.832C444.96 158.712 439.68 160.152 433.472 160.152ZM422.432 128.28H443.84C443.648 124.504 442.592 121.688 440.672 119.832C438.816 117.976 436.384 117.048 433.376 117.048C430.368 117.048 427.872 118.04 425.888 120.024C423.968 121.944 422.816 124.696 422.432 128.28ZM467.523 159V107.544H480.484L481.06 122.616L479.236 122.136C479.748 118.296 480.772 115.224 482.308 112.92C483.908 110.616 485.892 108.952 488.26 107.928C490.628 106.904 493.22 106.392 496.036 106.392C499.748 106.392 502.884 107.192 505.444 108.792C508.068 110.392 510.052 112.664 511.396 115.608C512.804 118.488 513.508 121.912 513.508 125.88V159H499.108V130.68C499.108 127.928 498.884 125.592 498.436 123.672C497.988 121.752 497.188 120.312 496.036 119.352C494.884 118.328 493.284 117.816 491.236 117.816C488.228 117.816 485.924 118.936 484.324 121.176C482.724 123.352 481.924 126.52 481.924 130.68V159H467.523ZM538.901 159C534.677 159 531.381 157.944 529.013 155.832C526.645 153.72 525.461 150.296 525.461 145.56V90.84H539.861V144.024C539.861 145.56 540.213 146.648 540.917 147.288C541.621 147.928 542.645 148.248 543.989 148.248H547.445V159H538.901ZM556.498 173.4V162.648H563.314C564.978 162.648 566.194 162.392 566.962 161.88C567.794 161.432 568.434 160.6 568.882 159.384L569.938 156.408H566.002L547.954 107.544H562.642L574.45 142.968L585.49 107.544H600.177L580.402 163.896C579.25 167.288 577.586 169.72 575.41 171.192C573.234 172.664 570.194 173.4 566.29 173.4H556.498Z"
				fill="#FAFAFA"
			/>
		</svg>
	);
}

function CheckGlyph({ color }: { color: string }) {
	return (
		<svg
			width={15}
			height={15}
			viewBox="0 0 16 16"
			fill="none"
			xmlns="http://www.w3.org/2000/svg"
			style={{ flexShrink: 0, marginTop: 3 }}
		>
			<path
				d="M3.2 8.4L6.4 11.6L12.8 4.8"
				stroke={color}
				strokeWidth="1.9"
				strokeLinecap="round"
				strokeLinejoin="round"
			/>
		</svg>
	);
}

function ArrowGlyph({ color }: { color: string }) {
	return (
		<svg
			width={15}
			height={15}
			viewBox="0 0 16 16"
			fill="none"
			xmlns="http://www.w3.org/2000/svg"
			style={{ flexShrink: 0, marginTop: 3 }}
		>
			<path
				d="M3 8H12.5M9 4.5L12.5 8L9 11.5"
				stroke={color}
				strokeWidth="1.8"
				strokeLinecap="round"
				strokeLinejoin="round"
			/>
		</svg>
	);
}

function BrandTile({
	badge,
	size = 44,
}: {
	badge: OgBrandBadge;
	size?: number;
}) {
	const iconSize = Math.round(size * 0.6);
	return (
		<div
			style={{
				display: "flex",
				alignItems: "center",
				justifyContent: "center",
				width: size,
				height: size,
				borderRadius: 11,
				backgroundColor: COLOR.tileBg,
				border: `1px solid ${COLOR.tileBorder}`,
				boxShadow: "0 8px 24px rgba(0, 0, 0, 0.45)",
			}}
		>
			<img
				src={badge.src}
				width={iconSize}
				height={iconSize}
				style={{
					width: iconSize,
					height: iconSize,
					objectFit: "contain",
				}}
			/>
		</div>
	);
}

function ShotFrame({ shot, label }: { shot: OgShotId; label?: string }) {
	const caption = label ?? SHOT_LABELS[shot];
	const crop = SHOT_CROP[shot];
	return (
		<div
			style={{
				display: "flex",
				flexDirection: "column",
				width: "100%",
				height: "100%",
				backgroundColor: COLOR.frameBg,
				borderTop: `1px solid ${COLOR.frameBorder}`,
				borderLeft: `1px solid ${COLOR.frameBorder}`,
				borderTopLeftRadius: 14,
				overflow: "hidden",
				boxShadow: "-16px 20px 56px rgba(0, 0, 0, 0.78)",
			}}
		>
			<div
				style={{
					display: "flex",
					alignItems: "center",
					justifyContent: "space-between",
					height: 38,
					paddingLeft: 16,
					paddingRight: 18,
					backgroundColor: COLOR.frameHeader,
					borderBottom: `1px solid ${COLOR.frameInnerBorder}`,
					flexShrink: 0,
				}}
			>
				<div style={{ display: "flex", alignItems: "center", gap: 6 }}>
					<div
						style={{
							width: 8,
							height: 8,
							borderRadius: 99,
							backgroundColor: "#3A3A44",
						}}
					/>
					<div
						style={{
							width: 8,
							height: 8,
							borderRadius: 99,
							backgroundColor: "#3A3A44",
						}}
					/>
					<div
						style={{
							width: 8,
							height: 8,
							borderRadius: 99,
							backgroundColor: "#3A3A44",
						}}
					/>
				</div>
				<div
					style={{
						fontFamily: FONT_MONO,
						fontSize: 12.5,
						fontWeight: 500,
						color: COLOR.codeMuted,
					}}
				>
					{caption}
				</div>
			</div>
			<div
				style={{
					display: "flex",
					flex: 1,
					width: "100%",
					overflow: "hidden",
					backgroundColor: "#FFFFFF",
					position: "relative",
				}}
			>
				<img
					src={`og-shot:${shot}`}
					style={{
						position: "absolute",
						top: crop.top,
						left: crop.left,
						width: crop.width,
						height: crop.height,
						objectFit: "cover",
						objectPosition: "left top",
					}}
				/>
			</div>
		</div>
	);
}

function TerminalFrame({ command }: { command?: string }) {
	const session = cliLinesFor(command);
	return (
		<div
			style={{
				display: "flex",
				flexDirection: "column",
				width: "100%",
				height: "100%",
				backgroundColor: COLOR.frameBg,
				borderTop: `1px solid ${COLOR.frameBorder}`,
				borderLeft: `1px solid ${COLOR.frameBorder}`,
				borderTopLeftRadius: 14,
				overflow: "hidden",
				boxShadow: "-16px 20px 56px rgba(0, 0, 0, 0.78)",
			}}
		>
			<div
				style={{
					display: "flex",
					alignItems: "center",
					justifyContent: "space-between",
					height: 38,
					paddingLeft: 16,
					paddingRight: 18,
					backgroundColor: COLOR.frameHeader,
					borderBottom: `1px solid ${COLOR.frameInnerBorder}`,
					flexShrink: 0,
				}}
			>
				<div style={{ display: "flex", alignItems: "center", gap: 7 }}>
					<div
						style={{
							width: 8,
							height: 8,
							borderRadius: 99,
							backgroundColor: "#3A3A44",
						}}
					/>
					<div
						style={{
							width: 8,
							height: 8,
							borderRadius: 99,
							backgroundColor: "#3A3A44",
						}}
					/>
					<div
						style={{
							width: 8,
							height: 8,
							borderRadius: 99,
							backgroundColor: "#3A3A44",
						}}
					/>
				</div>
				<div
					style={{
						fontFamily: FONT_MONO,
						fontSize: 13,
						fontWeight: 500,
						color: COLOR.codeMuted,
					}}
				>
					{session.title}
				</div>
			</div>
			<div
				style={{
					display: "flex",
					flexDirection: "column",
					justifyContent: "space-between",
					flex: 1,
					padding: "26px 28px 28px",
					fontFamily: FONT_MONO,
					fontSize: 15.5,
					lineHeight: 1.5,
				}}
			>
				<div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
					{session.lines.map((line, index) => {
						const color =
							line.kind === "cmd"
								? COLOR.codeText
								: line.kind === "ok"
									? COLOR.codeString
									: line.kind === "accent"
										? COLOR.codeKeyword
										: COLOR.codeMuted;
						return (
							<div
								key={`${index}-${line.text}`}
								style={{
									display: "flex",
									alignItems: "flex-start",
									gap: 10,
									color,
									fontWeight: line.kind === "cmd" ? 600 : 400,
									marginTop: line.kind === "cmd" && index > 0 ? 12 : 0,
								}}
							>
								{line.kind === "cmd" ? (
									<span style={{ color: COLOR.codeKeyword }}>$</span>
								) : line.kind === "ok" ? (
									<CheckGlyph color={COLOR.codeString} />
								) : line.kind === "accent" ? (
									<ArrowGlyph color={COLOR.codeKeyword} />
								) : (
									<span style={{ width: 15 }} />
								)}
								<span>{line.text}</span>
							</div>
						);
					})}
				</div>
				<div
					style={{
						display: "flex",
						alignItems: "center",
						justifyContent: "space-between",
						paddingTop: 14,
						borderTop: `1px solid ${COLOR.frameInnerBorder}`,
						fontSize: 13,
						color: COLOR.codeMuted,
					}}
				>
					<span>@senlys/cli@next</span>
					<span>--json · --yes</span>
				</div>
			</div>
		</div>
	);
}

interface CodeSegment {
	text: string;
	color?: string;
}

const SCHEMA_CODE_LINES: CodeSegment[][] = [
	[
		{ text: "export const ", color: COLOR.codeKeyword },
		{ text: "invoices = " },
		{ text: "defineTable", color: COLOR.codeFunction },
		{ text: "(" },
		{ text: '"invoices"', color: COLOR.codeString },
		{ text: ", {" },
	],
	[
		{ text: "  id", color: COLOR.codeProperty },
		{ text: ": " },
		{ text: "id", color: COLOR.codeFunction },
		{ text: "()." },
		{ text: "primaryKey", color: COLOR.codeFunction },
		{ text: "()," },
	],
	[
		{ text: "  customer_id", color: COLOR.codeProperty },
		{ text: ": " },
		{ text: "uuid", color: COLOR.codeFunction },
		{ text: "()." },
		{ text: "notNull", color: COLOR.codeFunction },
		{ text: "()," },
	],
	[
		{ text: "  currency", color: COLOR.codeProperty },
		{ text: ": " },
		{ text: "string", color: COLOR.codeFunction },
		{ text: "(" },
		{ text: "3", color: COLOR.codeConstant },
		{ text: ")." },
		{ text: "notNull", color: COLOR.codeFunction },
		{ text: "()," },
	],
	[
		{ text: "  amount_due", color: COLOR.codeProperty },
		{ text: ": " },
		{ text: "bigint", color: COLOR.codeFunction },
		{ text: "()." },
		{ text: "notNull", color: COLOR.codeFunction },
		{ text: "()," },
	],
	[
		{ text: "  status", color: COLOR.codeProperty },
		{ text: ": " },
		{ text: "enumType", color: COLOR.codeFunction },
		{ text: "([" },
		{ text: '"open"', color: COLOR.codeString },
		{ text: ", " },
		{ text: '"paid"', color: COLOR.codeString },
		{ text: "])," },
	],
	[
		{ text: "  created_at", color: COLOR.codeProperty },
		{ text: ": " },
		{ text: "timestamp", color: COLOR.codeFunction },
		{ text: "()." },
		{ text: "defaultNow", color: COLOR.codeFunction },
		{ text: "()," },
	],
	[{ text: "});" }],
];

function SchemaCodeFrame() {
	return (
		<div
			style={{
				display: "flex",
				flexDirection: "column",
				width: "100%",
				height: "100%",
				backgroundColor: COLOR.frameBg,
				borderTop: `1px solid ${COLOR.frameBorder}`,
				borderLeft: `1px solid ${COLOR.frameBorder}`,
				borderTopLeftRadius: 14,
				overflow: "hidden",
				boxShadow: "-16px 20px 56px rgba(0, 0, 0, 0.78)",
			}}
		>
			<div
				style={{
					display: "flex",
					alignItems: "center",
					justifyContent: "space-between",
					height: 38,
					paddingLeft: 18,
					paddingRight: 18,
					backgroundColor: COLOR.frameHeader,
					borderBottom: `1px solid ${COLOR.frameInnerBorder}`,
					flexShrink: 0,
				}}
			>
				<div
					style={{
						fontFamily: FONT_MONO,
						fontSize: 13,
						fontWeight: 500,
						color: COLOR.codeText,
					}}
				>
					schema.ts
				</div>
				<div
					style={{
						fontFamily: FONT_MONO,
						fontSize: 12.5,
						fontWeight: 500,
						color: COLOR.codeMuted,
					}}
				>
					PostgreSQL · MySQL
				</div>
			</div>
			<div
				style={{
					display: "flex",
					flexDirection: "column",
					justifyContent: "space-between",
					flex: 1,
					padding: "24px 26px 28px 22px",
					fontFamily: FONT_MONO,
					fontSize: 15,
					lineHeight: 1.7,
					color: COLOR.codeText,
				}}
			>
				<div style={{ display: "flex", flexDirection: "column", gap: 5 }}>
					{SCHEMA_CODE_LINES.map((segments, index) => (
						<div
							key={index}
							style={{
								display: "flex",
								alignItems: "center",
							}}
						>
							<span
								style={{
									width: 28,
									color: COLOR.codeGutter,
									fontSize: 12.5,
									flexShrink: 0,
								}}
							>
								{String(index + 1).padStart(2, "0")}
							</span>
							<div style={{ display: "flex", whiteSpace: "pre" }}>
								{segments.map((segment, segIndex) => (
									<span
										key={segIndex}
										style={{
											color: segment.color ?? COLOR.codeText,
											whiteSpace: "pre",
										}}
									>
										{segment.text}
									</span>
								))}
							</div>
						</div>
					))}
				</div>
				<div
					style={{
						display: "flex",
						alignItems: "center",
						justifyContent: "space-between",
						paddingTop: 14,
						borderTop: `1px solid ${COLOR.frameInnerBorder}`,
						fontSize: 13,
						color: COLOR.codeMuted,
					}}
				>
					<span>@senlys/schema@next</span>
					<span>InferSelect · InferInsert</span>
				</div>
			</div>
		</div>
	);
}

function Breadcrumb({
	section,
	group,
	variant,
}: {
	section?: string;
	group?: string;
	variant: OgVariant;
}) {
	if (variant === "home") {
		return (
			<div
				style={{
					display: "flex",
					alignItems: "center",
					gap: 10,
					fontFamily: FONT_MONO,
					fontSize: 15,
					fontWeight: 500,
					color: COLOR.secondary,
				}}
			>
				<div
					style={{
						width: 7,
						height: 7,
						borderRadius: 2,
						backgroundColor: COLOR.brand,
					}}
				/>
				<span>Open-source TypeScript billing</span>
			</div>
		);
	}

	const parts = [section, group].filter(
		(value, index, list): value is string =>
			Boolean(value) && list.indexOf(value) === index,
	);
	if (parts.length === 0) return null;

	return (
		<div
			style={{
				display: "flex",
				alignItems: "center",
				gap: 10,
				fontFamily: FONT_MONO,
				fontSize: 15,
				fontWeight: 500,
				color: COLOR.muted,
			}}
		>
			{parts.map((part, index) => {
				const isLast = index === parts.length - 1;
				return (
					<div
						key={part}
						style={{ display: "flex", alignItems: "center", gap: 10 }}
					>
						{index > 0 ? <span style={{ color: "#3F3F46" }}>/</span> : null}
						<span
							style={{
								color: isLast ? COLOR.brandLight : COLOR.secondary,
							}}
						>
							{part}
						</span>
					</div>
				);
			})}
		</div>
	);
}

export function OgImage({
	title,
	description,
	variant = "docs",
	section,
	group,
	path,
	footerNote,
	shot,
	shotLabel,
	brand,
	brands,
	errorCode,
	cliCommand,
}: OgImageProps) {
	const isSplit =
		variant === "showcase" ||
		variant === "terminal" ||
		variant === "code" ||
		variant === "ui";

	const resolvedTitleSize = displayTitleSize(title, isSplit);
	const resolvedDescription = clampText(description, isSplit ? 142 : 148);
	const routeLabel = formatRoutePath(path);
	const rightFooter =
		footerNote ??
		(variant === "home"
			? "Mobile money · Stablecoins · Own database"
			: section
				? section
				: "Open-source billing for TypeScript");

	let rightVisual: ReactNode = null;
	if (variant === "showcase") {
		rightVisual = <ShotFrame shot={shot ?? "hero"} label={shotLabel} />;
	} else if (variant === "terminal") {
		rightVisual = <TerminalFrame command={cliCommand} />;
	} else if (variant === "code") {
		rightVisual = <SchemaCodeFrame />;
	} else if (variant === "ui") {
		rightVisual = (
			<ShotFrame
				shot={shot ?? "customers"}
				label={shotLabel ?? "Billing screens"}
			/>
		);
	}

	const badgeList = brands && brands.length > 0 ? brands : brand ? [brand] : [];

	if (variant === "home") {
		return (
			<div
				style={{
					display: "flex",
					flexDirection: "column",
					width: "100%",
					height: "100%",
					backgroundColor: COLOR.canvas,
					color: COLOR.ink,
					fontFamily: FONT_BODY,
					position: "relative",
					overflow: "hidden",
				}}
			>
				<img
					src="og-bg:terrain-center"
					style={{
						position: "absolute",
						top: 66,
						left: 0,
						width: 1200,
						height: 630,
						objectFit: "cover",
					}}
				/>

				<div
					style={{
						position: "absolute",
						bottom: 0,
						left: 0,
						right: 0,
						height: 116,
						backgroundImage:
							"linear-gradient(180deg, rgba(9, 9, 11, 0) 0%, rgba(9, 9, 11, 0.9) 80%, rgba(9, 9, 11, 0.96) 100%)",
					}}
				/>

				<div
					style={{
						display: "flex",
						alignItems: "center",
						justifyContent: "space-between",
						padding: "40px 56px 0",
						position: "relative",
					}}
				>
					<SenlyWordmark height={30} />
					<Breadcrumb section={section} group={group} variant={variant} />
				</div>

				<div
					style={{
						display: "flex",
						flexDirection: "column",
						alignItems: "center",
						justifyContent: "center",
						flex: 1,
						padding: "0 92px 192px",
						gap: 18,
						textAlign: "center",
						position: "relative",
					}}
				>
					<div
						style={{
							fontFamily: FONT_DISPLAY,
							fontSize: 64,
							fontWeight: 600,
							lineHeight: 1.04,
							letterSpacing: "-0.04em",
							color: COLOR.ink,
							maxWidth: 920,
						}}
					>
						{title}
					</div>
					{resolvedDescription ? (
						<div
							style={{
								fontFamily: FONT_BODY,
								fontSize: 21.5,
								fontWeight: 400,
								lineHeight: 1.44,
								color: COLOR.secondary,
								maxWidth: 740,
							}}
						>
							{resolvedDescription}
						</div>
					) : null}
				</div>

				<div
					style={{
						position: "absolute",
						bottom: 28,
						left: 56,
						right: 56,
						display: "flex",
						alignItems: "center",
						justifyContent: "space-between",
					}}
				>
					<div
						style={{
							fontFamily: FONT_MONO,
							fontSize: 16,
							fontWeight: 500,
							color: COLOR.ink,
						}}
					>
						{routeLabel}
					</div>
					<div
						style={{
							fontFamily: FONT_BODY,
							fontSize: 16,
							fontWeight: 500,
							color: COLOR.secondary,
						}}
					>
						{rightFooter}
					</div>
				</div>
			</div>
		);
	}

	return (
		<div
			style={{
				display: "flex",
				flexDirection: "column",
				width: "100%",
				height: "100%",
				backgroundColor: COLOR.canvas,
				color: COLOR.ink,
				fontFamily: FONT_BODY,
				position: "relative",
				overflow: "hidden",
			}}
		>
			<img
				src={isSplit ? "og-bg:terrain-split" : "og-bg:terrain-center"}
				style={{
					position: "absolute",
					top: isSplit ? 28 : 66,
					left: 0,
					width: 1200,
					height: 630,
					objectFit: "cover",
				}}
			/>

			<div
				style={{
					position: "absolute",
					bottom: 0,
					left: 0,
					right: 0,
					height: isSplit ? 124 : 116,
					backgroundImage:
						"linear-gradient(180deg, rgba(9, 9, 11, 0) 0%, rgba(9, 9, 11, 0.9) 78%, rgba(9, 9, 11, 0.96) 100%)",
				}}
			/>

			<div
				style={{
					display: "flex",
					alignItems: "center",
					justifyContent: "space-between",
					padding: isSplit ? "38px 52px 0" : "42px 56px 0",
					position: "relative",
				}}
			>
				<SenlyWordmark height={28} />
				<Breadcrumb section={section} group={group} variant={variant} />
			</div>

			{isSplit ? (
				<div
					style={{
						display: "flex",
						flexDirection: "row",
						flex: 1,
						paddingTop: 22,
						paddingLeft: 52,
						position: "relative",
						overflow: "hidden",
					}}
				>
					<div
						style={{
							display: "flex",
							flexDirection: "column",
							justifyContent: "space-between",
							width: 536,
							paddingRight: 36,
							paddingBottom: 32,
							flexShrink: 0,
						}}
					>
						<div
							style={{
								display: "flex",
								flexDirection: "column",
								justifyContent: "center",
								flex: 1,
								paddingBottom: 64,
								gap: 18,
							}}
						>
							{badgeList.length > 0 ? (
								<div style={{ display: "flex", alignItems: "center", gap: 10 }}>
									{badgeList.map((item) => (
										<BrandTile key={item.src} badge={item} size={42} />
									))}
									{badgeList.length === 1 &&
									badgeList[0] &&
									badgeList[0].label.toLowerCase() !==
										title.trim().toLowerCase() ? (
										<span
											style={{
												fontFamily: FONT_MONO,
												fontSize: 15,
												fontWeight: 500,
												color: COLOR.secondary,
												marginLeft: 2,
											}}
										>
											{badgeList[0].label}
										</span>
									) : null}
								</div>
							) : null}

							<div
								style={{
									fontFamily: FONT_DISPLAY,
									fontSize: resolvedTitleSize,
									fontWeight: 600,
									lineHeight: 1.06,
									letterSpacing: "-0.035em",
									color: COLOR.ink,
								}}
							>
								{title}
							</div>

							{resolvedDescription ? (
								<div
									style={{
										fontFamily: FONT_BODY,
										fontSize: 20,
										fontWeight: 400,
										lineHeight: 1.48,
										color: COLOR.secondary,
									}}
								>
									{resolvedDescription}
								</div>
							) : null}
						</div>

						<div
							style={{
								display: "flex",
								flexDirection: "column",
								gap: 4,
							}}
						>
							<div
								style={{
									fontFamily: FONT_MONO,
									fontSize: 15.5,
									fontWeight: 500,
									color: COLOR.ink,
								}}
							>
								{routeLabel}
							</div>
							<div
								style={{
									fontFamily: FONT_BODY,
									fontSize: 14.5,
									fontWeight: 400,
									color: COLOR.secondary,
								}}
							>
								{rightFooter}
							</div>
						</div>
					</div>

					<div
						style={{
							display: "flex",
							flex: 1,
							paddingTop: 6,
							overflow: "hidden",
						}}
					>
						{rightVisual}
					</div>
				</div>
			) : (
				<>
					<div
						style={{
							display: "flex",
							flexDirection: "column",
							justifyContent: "center",
							flex: 1,
							padding: "0 72px 196px 56px",
							gap: 18,
							position: "relative",
						}}
					>
						{variant === "error" && errorCode ? (
							<div style={{ display: "flex", alignItems: "center" }}>
								<div
									style={{
										display: "flex",
										alignItems: "center",
										gap: 10,
										padding: "8px 15px",
										borderRadius: 8,
										backgroundColor: COLOR.errorBg,
										border: `1px solid ${COLOR.errorBorder}`,
										fontFamily: FONT_MONO,
										fontSize: 16,
										fontWeight: 500,
										color: COLOR.errorText,
									}}
								>
									<div
										style={{
											width: 8,
											height: 8,
											borderRadius: 99,
											backgroundColor: COLOR.errorDot,
										}}
									/>
									<span>
										{errorCode.toLowerCase() === title.trim().toLowerCase()
											? "Error reference"
											: errorCode}
									</span>
								</div>
							</div>
						) : badgeList.length > 0 ? (
							<div style={{ display: "flex", alignItems: "center", gap: 14 }}>
								{badgeList.map((item) => (
									<BrandTile key={item.src} badge={item} size={54} />
								))}
								{badgeList.length === 1 &&
								badgeList[0] &&
								badgeList[0].label.toLowerCase() !==
									title.trim().toLowerCase() ? (
									<span
										style={{
											fontFamily: FONT_MONO,
											fontSize: 17,
											fontWeight: 500,
											color: COLOR.secondary,
										}}
									>
										{badgeList[0].label}
									</span>
								) : null}
							</div>
						) : null}

						<div
							style={{
								fontFamily: FONT_DISPLAY,
								fontSize: resolvedTitleSize,
								fontWeight: 600,
								lineHeight: 1.07,
								letterSpacing: "-0.035em",
								color: COLOR.ink,
								maxWidth: 940,
							}}
						>
							{title}
						</div>

						{resolvedDescription ? (
							<div
								style={{
									fontFamily: FONT_BODY,
									fontSize: 23,
									fontWeight: 400,
									lineHeight: 1.48,
									color: COLOR.secondary,
									maxWidth: 840,
								}}
							>
								{resolvedDescription}
							</div>
						) : null}
					</div>

					<div
						style={{
							position: "absolute",
							bottom: 28,
							left: 56,
							right: 56,
							display: "flex",
							alignItems: "center",
							justifyContent: "space-between",
						}}
					>
						<div
							style={{
								fontFamily: FONT_MONO,
								fontSize: 16,
								fontWeight: 500,
								color: COLOR.ink,
							}}
						>
							{routeLabel}
						</div>
						<div
							style={{
								fontFamily: FONT_BODY,
								fontSize: 16,
								fontWeight: 500,
								color: COLOR.secondary,
							}}
						>
							{rightFooter}
						</div>
					</div>
				</>
			)}
		</div>
	);
}

const SCHEMA_BRANDS: OgBrandBadge[] = [
	{ src: "og-logo:postgresql", label: "PostgreSQL" },
	{ src: "og-logo:mysql", label: "MySQL" },
];

const UI_BRANDS: OgBrandBadge[] = [
	{ src: "og-logo:react", label: "React" },
	{ src: "og-logo:vue", label: "Vue" },
	{ src: "og-logo:svelte", label: "Svelte" },
];

export function docsOgProps({
	title,
	description,
	url,
	slugs,
	section,
	group,
}: {
	title: string;
	description?: string;
	url: string;
	slugs: string[];
	section?: string;
	group?: string;
}): OgImageProps {
	const footerNote = sectionDescriptionOf(section);
	const brand = ogBrandLogoForUrl(url);

	if (url.startsWith("/docs/errors/") && slugs.length > 2) {
		const slug = slugs.at(-1);
		return {
			variant: "error",
			title,
			description,
			section: section ?? "API reference",
			group: group || "Errors",
			path: url,
			footerNote,
			errorCode: slug ? slug.replaceAll("-", "_") : undefined,
		};
	}

	if (url === "/docs/cli" || url.startsWith("/docs/cli/")) {
		return {
			variant: "terminal",
			title,
			description,
			section: section ?? "CLI",
			group,
			path: url,
			footerNote,
			cliCommand: slugs.at(-1),
		};
	}

	if (url === "/docs/schema" || url.startsWith("/docs/schema/")) {
		return {
			variant: "code",
			title,
			description,
			section: section ?? "Schema",
			group,
			path: url,
			footerNote,
			brands: brand ? [brand] : SCHEMA_BRANDS,
		};
	}

	if (
		url === "/docs/ui" ||
		url.startsWith("/docs/ui/") ||
		url === "/docs/senly-ui" ||
		url.startsWith("/docs/senly-ui/")
	) {
		return {
			variant: "ui",
			title,
			description,
			section: section ?? "Senly UI",
			group,
			path: url,
			footerNote,
			brands: brand ? [brand] : UI_BRANDS,
			shot: "customers",
		};
	}

	const shot = ogShotForUrl(url);
	if (shot) {
		return {
			variant: "showcase",
			title,
			description,
			section: section ?? "Docs",
			group,
			path: url,
			footerNote,
			shot,
			brand,
		};
	}

	return {
		variant: "docs",
		title,
		description,
		section: section ?? "Docs",
		group,
		path: url,
		footerNote,
		brand,
	};
}
