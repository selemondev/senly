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
	{ name: "brand / primary", value: "#ff5800" },
	{ name: "primary hover", value: "#e34e00" },
	{ name: "primary border", value: "#c64200" },
	{ name: "foreground", value: "#141312" },
	{ name: "background", value: "#f7f7f7" },
	{ name: "card", value: "#ffffff" },
	{ name: "secondary", value: "#efeeed" },
	{ name: "muted foreground", value: "#655f5a" },
	{ name: "border", value: "#e8e6e4" },
	{ name: "destructive", value: "#cc272e" },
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
