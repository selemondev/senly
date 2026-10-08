export type ThemeMode = "light" | "dark";

/** The radius tokens Checkout reads; its outer card radius is fixed in the library. */
type Radii = { small: string; control: string; large: string };

export type Preset = {
	id: "orange" | "blue" | "green" | "violet";
	name: string;
	/** The colour the merchant picks: rings, check marks, accents. */
	brand: string;
	/** Button fill; darker than `brand` where white text on `brand` would fall under 4.5:1. */
	primary: string;
	radii: Radii;
	/** A self-hosted variable face; the showcase imports every one it names. */
	font: string;
};

export const PRESETS = [
	{
		id: "orange",
		name: "Orange",
		brand: "#ff5800",
		primary: "#d14800",
		radii: { small: "0.25rem", control: "0.375rem", large: "0.5rem" },
		font: '"Inter Variable", sans-serif',
	},
	{
		id: "blue",
		name: "Blue",
		brand: "#1d4ed8",
		primary: "#1d4ed8",
		radii: { small: "0rem", control: "0.125rem", large: "0.125rem" },
		font: '"IBM Plex Sans Variable", sans-serif',
	},
	{
		id: "green",
		name: "Green",
		brand: "#16a34a",
		primary: "#15803d",
		radii: { small: "0.5rem", control: "1.25rem", large: "0.875rem" },
		font: '"DM Sans Variable", sans-serif',
	},
	{
		id: "violet",
		name: "Violet",
		brand: "#7c3aed",
		primary: "#6d28d9",
		radii: { small: "0.375rem", control: "0.625rem", large: "0.75rem" },
		font: '"Geist Variable", sans-serif',
	},
] as const satisfies readonly Preset[];

export const MODES: readonly { value: ThemeMode; label: string }[] = [
	{ value: "light", label: "Light" },
	{ value: "dark", label: "Dark" },
];

type Oklab = readonly [l: number, a: number, b: number];

/** `#rrggbb` to linear-light sRGB channels in 0–1. */
const linearRgb = (hex: string) =>
	// SAFETY: mapping the three channel offsets yields exactly three numbers.
	[1, 3, 5].map((at) => {
		const channel = Number.parseInt(hex.slice(at, at + 2), 16) / 255;
		return channel <= 0.04045
			? channel / 12.92
			: ((channel + 0.055) / 1.055) ** 2.4;
	}) as [r: number, g: number, b: number];

const toGamma = (channel: number) =>
	channel <= 0.0031308 ? channel * 12.92 : 1.055 * channel ** (1 / 2.4) - 0.055;

function hexToOklab(hex: string): Oklab {
	const [r, g, b] = linearRgb(hex);
	const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
	const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
	const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
	return [
		0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
		1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
		0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
	];
}

function oklabToHex([L, A, B]: Oklab): string {
	const l = (L + 0.3963377774 * A + 0.2158037573 * B) ** 3;
	const m = (L - 0.1055613458 * A - 0.0638541728 * B) ** 3;
	const s = (L - 0.0894841775 * A - 1.291485548 * B) ** 3;
	const rgb = [
		4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
		-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
		-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
	];
	return `#${rgb
		.map((channel) =>
			Math.round(Math.min(1, Math.max(0, toGamma(channel))) * 255)
				.toString(16)
				.padStart(2, "0"),
		)
		.join("")}`;
}

/** `color-mix(in oklab, colour (100 - amount)%, black | white)`, resolved to hex. */
function mix(colour: string, toward: "black" | "white", amount: number) {
	const [l, a, b] = hexToOklab(colour);
	const keep = 1 - amount / 100;
	const end = toward === "white" ? amount / 100 : 0;
	return oklabToHex([l * keep + end, a * keep, b * keep]);
}

function luminance(hex: string) {
	const [r, g, b] = linearRgb(hex);
	return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** The lightest dark-theme surface brand text sits on (`--senly-color-popover`). */
const DARK_SURFACE = luminance("#212126");

/**
 * Dark mode uses the brand as text (accent links, chips), so it lightens in 5% steps until it
 * reaches 4.5:1 on the dark surfaces.
 */
function brandForDark(brand: string) {
	for (let amount = 0; amount < 60; amount += 5) {
		const lifted = mix(brand, "white", amount);
		if ((luminance(lifted) + 0.05) / (DARK_SURFACE + 0.05) >= 4.5)
			return lifted;
	}
	return mix(brand, "white", 60);
}

export type ThemeVars = readonly (readonly [property: string, value: string])[];

/**
 * The custom properties one preset sets in one mode, in declaration order. Colours mirror the token
 * sheet: rings and emphasis go darker on light surfaces and lighter on dark ones.
 */
export function themeVars(preset: Preset, mode: ThemeMode): ThemeVars {
	const { primary, radii } = preset;
	const hover = mix(primary, "black", 12);
	const bothModes: ThemeVars = [
		["--senly-radius-small", radii.small],
		["--senly-radius-control", radii.control],
		["--senly-radius-large", radii.large],
		["--senly-font-sans", preset.font],
	];
	if (mode === "light") {
		const deeper = mix(preset.brand, "black", 20);
		return [
			["--senly-color-brand", preset.brand],
			["--senly-color-brand-emphasis", deeper],
			["--senly-color-primary", primary],
			["--senly-color-primary-hover", hover],
			["--senly-color-primary-border", hover],
			["--senly-color-ring", deeper],
			...bothModes,
		];
	}
	const brand = brandForDark(preset.brand);
	const lighter = mix(brand, "white", 10);
	return [
		["--senly-color-brand", brand],
		["--senly-color-brand-emphasis", lighter],
		["--senly-color-primary", primary],
		["--senly-color-primary-hover", hover],
		["--senly-color-primary-border", brand],
		["--senly-color-ring", lighter],
		...bothModes,
	];
}

/** The rule the preview applies, as a visitor would paste it. */
export function themeCss(mode: ThemeMode, vars: ThemeVars): string {
	const lines = vars.map(([property, value]) => `  ${property}: ${value};`);
	return [`[data-senly-theme="${mode}"] {`, ...lines, "}"].join("\n");
}
