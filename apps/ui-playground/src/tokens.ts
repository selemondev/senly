import senlyBrandingProfile from "../../../packages/ui/branding/senly-branding.json";

export interface Swatch {
	name: string;
	value: string;
}

/**
 * The Senly design tokens (mirrors `packages/ui/.shadcn/theme.css`). The brand
 * token `#ff5800` is the anchor; everything else is the neutral + support set
 * recolored around it.
 */
export const senlyPalette: Swatch[] = [
	{ name: "brand (accent)", value: "#ff5800" },
	{ name: "primary (fill)", value: "#e04e00" },
	{ name: "primary hover", value: "#c94600" },
	{ name: "foreground", value: "#131316" },
	{ name: "muted foreground", value: "#5f5f6f" },
	{ name: "background", value: "#f7f7f8" },
	{ name: "card", value: "#ffffff" },
	{ name: "muted", value: "#f0f0f2" },
	{ name: "raised", value: "#e6e6ea" },
	{ name: "destructive", value: "#d02334" },
	{ name: "success", value: "#1d7d3e" },
	{ name: "warning", value: "#f5a420" },
];

const brandingColors = (senlyBrandingProfile.colors ?? {}) as Record<
	string,
	string
>;

/**
 * The Senly branding profile stored in
 * `packages/ui/branding/senly-branding.json`. Surfaced here so the design
 * language can be inspected and built upon.
 */
export const senlyBranding = {
	overallConfidence: senlyBrandingProfile.confidence?.overall ?? 0,
	swatches: Object.entries(brandingColors).map(([name, value]) => ({
		name,
		value,
	})),
};
