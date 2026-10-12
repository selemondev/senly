/**
 * Measures label widths with a canvas in `font` (a CSS font shorthand, e.g.
 * from `getComputedStyle(tick).font`). Returns undefined where there is no
 * canvas (SSR), so the geometry falls back to its estimate.
 */
export function createCanvasTextMeasurer(
	font: string,
): ((text: string) => number) | undefined {
	if (!("document" in globalThis)) return undefined;
	const context = document.createElement("canvas").getContext("2d");
	if (!context) return undefined;
	context.font = font;
	const cache = new Map<string, number>();
	return (text) => {
		let width = cache.get(text);
		if (width === undefined) {
			width = context.measureText(text).width;
			cache.set(text, width);
		}
		return width;
	};
}
