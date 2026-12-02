import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

const tokens = readFileSync(
	new URL("../../src/styles/tokens.css", import.meta.url),
	"utf8",
);

function themeBlock(selector: string): Record<string, string> {
	const start = tokens.indexOf(selector);
	if (start === -1) throw new Error(`tokens.css has no ${selector} block`);
	const body = tokens.slice(
		tokens.indexOf("{", start) + 1,
		tokens.indexOf("}", start),
	);
	return Object.fromEntries(
		[...body.matchAll(/--senly-color-([a-z-]+):\s*(#[0-9a-f]{6});/g)].map(
			(match) => [match[1] ?? "", match[2] ?? ""],
		),
	);
}

function luminance(hex: string): number {
	const [r = 0, g = 0, b = 0] = [1, 3, 5].map((at) => {
		const channel = Number.parseInt(hex.slice(at, at + 2), 16) / 255;
		return channel <= 0.04045
			? channel / 12.92
			: ((channel + 0.055) / 1.055) ** 2.4;
	});
	return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: string, b: string): number {
	const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
	return ((hi ?? 0) + 0.05) / ((lo ?? 0) + 0.05);
}

const themes = {
	light: themeBlock(':root,\n[data-senly-theme="light"]'),
	dark: themeBlock('.dark,\n[data-senly-theme="dark"]'),
};

describe("tokens.css", () => {
	it("delivers the typeface instead of relying on the OS", () => {
		expect(tokens).toContain('@import "@fontsource-variable/inter"');
		expect(tokens).toMatch(/--senly-font-sans:\s*"Inter Variable"/);
	});

	it.each(Object.entries(themes))(
		"keeps %s white text on the primary fill at AA, at rest and hovered",
		(_theme, color) => {
			for (const fill of ["primary", "primary-hover"]) {
				expect(
					contrast(color["primary-foreground"] ?? "", color[fill] ?? ""),
					`primary-foreground on ${fill}`,
				).toBeGreaterThanOrEqual(4.5);
			}
		},
	);

	it.each(Object.entries(themes))(
		"keeps every %s status text pair at AA and the ring at 3:1",
		(_theme, color) => {
			const surfaces = ["background", "card", "popover", "muted"];
			const ratios: Record<string, number> = {};
			for (const tone of ["success", "warning", "destructive"]) {
				const text = color[`${tone}-subtle-foreground`] ?? "";
				for (const surface of [`${tone}-subtle`, ...surfaces]) {
					ratios[`${tone}-subtle-foreground on ${surface}`] = contrast(
						text,
						color[surface] ?? "",
					);
				}
				ratios[`${tone}-foreground on ${tone}`] = contrast(
					color[`${tone}-foreground`] ?? "",
					color[tone] ?? "",
				);
			}
			for (const [pair, ratio] of Object.entries(ratios)) {
				expect(ratio, pair).toBeGreaterThanOrEqual(4.5);
			}
			for (const surface of [...surfaces, "raised"]) {
				expect(
					contrast(color.ring ?? "", color[surface] ?? ""),
					`ring on ${surface}`,
				).toBeGreaterThanOrEqual(3);
			}
		},
	);

	it.each(Object.entries(themes))(
		"keeps %s brand text at AA on the page and on cards",
		(_theme, color) => {
			for (const surface of ["background", "card"]) {
				expect(
					contrast(color["brand-emphasis"] ?? "", color[surface] ?? ""),
					`brand-emphasis on ${surface}`,
				).toBeGreaterThanOrEqual(4.5);
			}
		},
	);
});
