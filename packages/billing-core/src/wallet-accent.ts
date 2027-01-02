import type { NetworkLogo } from "./networks";
import { networkLogoColor } from "./stablecoin-networks";
import { walletIcon } from "./wallet-resolve";

const HUE_BINS = 24;
const SAMPLE_SIZE = 32;

type Rgb = readonly [number, number, number];

function saturationAndLightness([r, g, b]: Rgb): [number, number] {
	const max = Math.max(r, g, b) / 255;
	const min = Math.min(r, g, b) / 255;
	const lightness = (max + min) / 2;
	const delta = max - min;
	if (delta === 0) return [0, lightness];
	return [delta / (1 - Math.abs(2 * lightness - 1)), lightness];
}

function hue([r, g, b]: Rgb): number {
	const max = Math.max(r, g, b);
	const delta = max - Math.min(r, g, b);
	if (delta === 0) return 0;
	const raw =
		max === r
			? ((g - b) / delta) % 6
			: max === g
				? (b - r) / delta + 2
				: (r - g) / delta + 4;
	return (raw * 60 + 360) % 360;
}

function toHex(rgb: Rgb): string {
	return `#${rgb.map((channel) => Math.round(channel).toString(16).padStart(2, "0")).join("")}`;
}

function vivid(rgb: Rgb): number {
	const [saturation, lightness] = saturationAndLightness(rgb);
	return saturation < 0.3 || lightness < 0.12 || lightness > 0.9
		? 0
		: saturation;
}

/** Returns the dominant vivid colour of RGBA pixel data as `#rrggbb`, or null when the pixels are grey, black or white. */
export function dominantColor(pixels: ArrayLike<number>): string | null {
	const weight = new Float64Array(HUE_BINS);
	const sums = Array.from({ length: HUE_BINS }, () => [0, 0, 0]);
	for (let index = 0; index + 3 < pixels.length; index += 4) {
		if ((pixels[index + 3] ?? 0) < 128) continue;
		const rgb: Rgb = [
			pixels[index] ?? 0,
			pixels[index + 1] ?? 0,
			pixels[index + 2] ?? 0,
		];
		const score = vivid(rgb);
		if (score === 0) continue;
		const bin = Math.floor(hue(rgb) / (360 / HUE_BINS)) % HUE_BINS;
		weight[bin] = (weight[bin] ?? 0) + score;
		const sum = sums[bin];
		if (!sum) continue;
		sum[0] = (sum[0] ?? 0) + rgb[0] * score;
		sum[1] = (sum[1] ?? 0) + rgb[1] * score;
		sum[2] = (sum[2] ?? 0) + rgb[2] * score;
	}
	let best = -1;
	for (let bin = 0; bin < HUE_BINS; bin++)
		if ((weight[bin] ?? 0) > (best < 0 ? 0 : (weight[best] ?? 0))) best = bin;
	if (best < 0) return null;
	const total = weight[best] ?? 1;
	const [r = 0, g = 0, b = 0] = sums[best] ?? [];
	return toHex([r / total, g / total, b / total]);
}

/** Returns the most vivid solid fill of a logo as `#rrggbb`, or null when it has none. */
export function logoAccent(logo: NetworkLogo): string | null {
	let best: { hex: string; score: number } | null = null;
	for (const path of logo.paths) {
		const match = /^#([0-9a-f]{6})$/i.exec(path.fill);
		if (!match?.[1]) continue;
		const value = Number.parseInt(match[1], 16);
		const rgb: Rgb = [(value >> 16) & 255, (value >> 8) & 255, value & 255];
		const score = vivid(rgb);
		if (score > (best?.score ?? 0)) best = { hex: toHex(rgb), score };
	}
	return best?.hex ?? null;
}

export function walletMark(
	name: string,
	icon: string | null,
	logo?: NetworkLogo | null,
) {
	const source = walletIcon(icon);
	if (!source && logo)
		return { source: null, accent: networkLogoColor(logo) ?? logoAccent(logo) };
	if (/^solflare(?: wallet)?$/i.test(name.trim()))
		return { source: null, accent: "#eeda0f" };
	return { source, accent: null };
}

const MAX_CACHED_ICONS = 32;
const MAX_CACHED_LENGTH = 65_536;
const accents = new Map<string, Promise<string | null>>();

async function sampleIcon(icon: string): Promise<string | null> {
	try {
		const image = new Image();
		image.src = icon;
		await image.decode();
		const canvas = document.createElement("canvas");
		canvas.width = SAMPLE_SIZE;
		canvas.height = SAMPLE_SIZE;
		const context = canvas.getContext("2d", { willReadFrequently: true });
		if (!context) return null;
		context.drawImage(image, 0, 0, SAMPLE_SIZE, SAMPLE_SIZE);
		return dominantColor(
			context.getImageData(0, 0, SAMPLE_SIZE, SAMPLE_SIZE).data,
		);
	} catch {
		return null;
	}
}

/** Resolves the dominant vivid colour of a `data:image/` wallet icon, cached per icon; null when it cannot be read. */
export function walletAccent(icon: string): Promise<string | null> {
	if (
		!walletIcon(icon) ||
		typeof document === "undefined" ||
		typeof Image === "undefined"
	)
		return Promise.resolve(null);
	if (icon.length > MAX_CACHED_LENGTH) return sampleIcon(icon);
	const cached = accents.get(icon);
	if (cached) return cached;
	const pending = sampleIcon(icon);
	if (accents.size >= MAX_CACHED_ICONS) {
		const oldest = accents.keys().next();
		if (!oldest.done) accents.delete(oldest.value);
	}
	accents.set(icon, pending);
	return pending;
}
