import type {
	CheckoutPaymentOption,
	CheckoutTransport,
} from "@senly/billing-core";
import {
	SIMULATED_NETWORKS,
	type SimulatedTransport,
} from "@senly/billing-core/test-support";
import jsQR from "jsqr";

export const BASE = SIMULATED_NETWORKS[0]!;
export const POLYGON = SIMULATED_NETWORKS[2]!;

export const TWO_CURRENCIES: readonly CheckoutPaymentOption[] = [
	{
		type: "mobile_money",
		currency: "KES",
		networks: [{ id: "mpesa", name: "M-Pesa", payWithReference: false }],
	},
	{ type: "stablecoin", currency: "USD", networks: SIMULATED_NETWORKS },
];

export function recordingTransport(
	transport: SimulatedTransport,
	order: string[],
): CheckoutTransport {
	return {
		paymentOptions: (signal) => transport.paymentOptions(signal),
		switchCurrency: (currency, signal) => {
			order.push(`switch:${currency}`);
			return transport.switchCurrency(currency, signal);
		},
		pay: (input, signal) => {
			order.push(
				`pay:${"type" in input.selection ? input.selection.type : "saved"}`,
			);
			return transport.pay(input, signal);
		},
		attempt: (signal) => transport.attempt(signal),
		reportTransaction: (input, signal) =>
			transport.reportTransaction(input, signal),
	};
}

export function inCurrency(
	transport: CheckoutTransport,
	currency: string,
): CheckoutTransport {
	return {
		paymentOptions: (signal) =>
			transport
				.paymentOptions(signal)
				.then((result) => ({ ...result, currency })),
		switchCurrency: (next, signal) => transport.switchCurrency(next, signal),
		pay: (input, signal) => transport.pay(input, signal),
		attempt: (signal) => transport.attempt(signal),
		reportTransaction: (input, signal) =>
			transport.reportTransaction(input, signal),
	};
}

export function control(host: HTMLElement, name: string): HTMLElement {
	const match = [...host.querySelectorAll<HTMLElement>("button, a")].find(
		(element) =>
			(
				element.getAttribute("aria-label") ??
				element.textContent ??
				""
			).trim() === name,
	);
	if (!match) throw new Error(`no control named "${name}"`);
	return match;
}

export function methodRadio(
	host: HTMLElement,
	label: string,
): HTMLInputElement {
	const header = [
		...host.querySelectorAll<HTMLLabelElement>(
			".senly-checkout__method-header",
		),
	].find(
		(element) =>
			element.querySelector(".senly-checkout__method-label")?.textContent ===
			label,
	);
	const radio = header?.querySelector<HTMLInputElement>("input[type=radio]");
	if (!radio) throw new Error(`no method row "${label}"`);
	return radio;
}

export function title(host: HTMLElement) {
	return host.querySelector(".senly-checkout__stablecoin-title")?.textContent;
}

export function payButton(host: HTMLElement) {
	return host.querySelector(".senly-checkout__pay");
}

type Box = { x: number; y: number; w: number; h: number; r: number };

function inRoundedRect(u: number, v: number, box: Box): boolean {
	if (u < box.x || v < box.y || u > box.x + box.w || v > box.y + box.h)
		return false;
	const r = Math.min(box.r, box.w / 2, box.h / 2);
	const cx = Math.min(Math.max(u, box.x + r), box.x + box.w - r);
	const cy = Math.min(Math.max(v, box.y + r), box.y + box.h - r);
	return (u - cx) ** 2 + (v - cy) ** 2 <= r * r;
}

export function decodeQr(svg: SVGSVGElement, scale = 8): string | null {
	const [minX = 0, minY = 0, extent = 0] = (svg.getAttribute("viewBox") ?? "")
		.split(" ")
		.map(Number);
	const width = Math.round(extent * scale);
	const shades = new Uint8Array(width * width).fill(128);
	const paint = (dark: boolean, hit: (u: number, v: number) => boolean) => {
		for (let py = 0; py < width; py++) {
			for (let px = 0; px < width; px++) {
				const u = minX + (px + 0.5) / scale;
				const v = minY + (py + 0.5) / scale;
				if (hit(u, v)) shades[py * width + px] = dark ? 0 : 255;
			}
		}
	};
	const num = (element: Element, name: string) =>
		Number(element.getAttribute(name) ?? 0);
	for (const element of svg.querySelectorAll(":scope > *, :scope > g > *")) {
		const tag = element.tagName.toLowerCase();
		if (tag === "rect") {
			const box = {
				x: num(element, "x"),
				y: num(element, "y"),
				w: num(element, "width"),
				h: num(element, "height"),
				r: num(element, "rx"),
			};
			const fill = element.getAttribute("fill");
			if (fill && fill !== "none") {
				const dark = fill !== "#ffffff";
				paint(dark, (u, v) => inRoundedRect(u, v, box));
			} else {
				const half = num(element, "stroke-width") / 2;
				const outer = {
					x: box.x - half,
					y: box.y - half,
					w: box.w + half * 2,
					h: box.h + half * 2,
					r: box.r + half,
				};
				const inner = {
					x: box.x + half,
					y: box.y + half,
					w: box.w - half * 2,
					h: box.h - half * 2,
					r: Math.max(0, box.r - half),
				};
				paint(
					true,
					(u, v) => inRoundedRect(u, v, outer) && !inRoundedRect(u, v, inner),
				);
			}
		} else if (tag === "path") {
			const dots = new Set<string>();
			let radius = 0;
			for (const match of (element.getAttribute("d") ?? "").matchAll(
				/M([\d.-]+) ([\d.-]+)a([\d.]+)/g,
			)) {
				radius = Number(match[3]);
				const cx = Number(match[1]) + radius;
				dots.add(`${Math.floor(cx)},${Math.floor(Number(match[2]))}`);
			}
			paint(true, (u, v) => {
				const x = Math.floor(u);
				const y = Math.floor(v);
				return (
					dots.has(`${x},${y}`) &&
					(u - x - 0.5) ** 2 + (v - y - 0.5) ** 2 <= radius * radius
				);
			});
		} else if (tag === "svg") {
			const cx = num(element, "x") + num(element, "width") / 2;
			const cy = num(element, "y") + num(element, "height") / 2;
			const r = num(element, "width") / 2;
			paint(true, (u, v) => (u - cx) ** 2 + (v - cy) ** 2 <= r * r);
		}
	}
	const pixels = new Uint8ClampedArray(width * width * 4);
	shades.forEach((shade, index) => {
		pixels.set([shade, shade, shade, 255], index * 4);
	});
	const result = jsQR(pixels, width, width, {
		inversionAttempts: "dontInvert",
	});
	return result
		? new TextDecoder().decode(new Uint8Array(result.binaryData))
		: null;
}
