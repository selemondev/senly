import senlyBrandingProfile from "../../../packages/ui/branding/senly-branding.json";

export interface Swatch {
	name: string;
	value: string;
}

/** Mirrors packages/ui/.shadcn/theme.css. */
export const senlyPalette: Swatch[] = [
	{ name: "brand (accent)", value: "#ff5800" },
	{ name: "primary (fill)", value: "#d14800" },
	{ name: "primary hover", value: "#bc4100" },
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

export const senlyBranding = {
	overallConfidence: senlyBrandingProfile.confidence?.overall ?? 0,
	swatches: Object.entries(brandingColors).map(([name, value]) => ({
		name,
		value,
	})),
};
