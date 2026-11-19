// @vitest-environment happy-dom
import {
	STABLECOIN_ASSET_LOGOS,
	WALLETCONNECT_LOGO,
} from "@senly/billing-core";
import jsQR from "jsqr";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { AddressText } from "../src/components/internal/stablecoin/address-text";
import { CopyButton } from "../src/components/internal/stablecoin/copy-button";
import { ProgressTrack } from "../src/components/internal/stablecoin/progress-track";
import { QrCode } from "../src/components/internal/stablecoin/qr-code";
import { WalletRow } from "../src/components/internal/stablecoin/wallet-row";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const WC_URI =
	"wc:7f6e504bfad60b485450578e05678ed3e8e8c4751d3c6160be17160d63ec90f9@2?relay-protocol=irn&symKey=587d5484ce2a2a6ee3ba1962fdd7e8588e06200c46823bd18fbd67def96ad303&expiryTimestamp=1705591515";
const ADDRESS = "0x8ba1f109551bD432803012645Ac136ddd64DBA72";

let root: Root | null = null;

function render(node: ReactNode): HTMLElement {
	const host = document.createElement("div");
	document.body.append(host);
	root = createRoot(host);
	act(() => root?.render(node));
	return host;
}

afterEach(() => {
	act(() => root?.unmount());
	root = null;
	document.body.innerHTML = "";
	vi.unstubAllGlobals();
});

type Box = { x: number; y: number; w: number; h: number; r: number };

function inRoundedRect(u: number, v: number, box: Box): boolean {
	if (u < box.x || v < box.y || u > box.x + box.w || v > box.y + box.h)
		return false;
	const r = Math.min(box.r, box.w / 2, box.h / 2);
	const cx = Math.min(Math.max(u, box.x + r), box.x + box.w - r);
	const cy = Math.min(Math.max(v, box.y + r), box.y + box.h - r);
	return (u - cx) ** 2 + (v - cy) ** 2 <= r * r;
}

function rasterize(svg: SVGSVGElement, scale = 8): string | null {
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

describe("QrCode", () => {
	it("decodes an address without a mark", () => {
		const host = render(<QrCode value={ADDRESS} label="Address QR code" />);
		const svg = host.querySelector("svg") as SVGSVGElement;
		expect(svg.getAttribute("role")).toBe("img");
		expect(svg.getAttribute("aria-label")).toBe("Address QR code");
		expect(rasterize(svg)).toBe(ADDRESS);
	});

	it("decodes an address under a solid centred mark", () => {
		const host = render(
			<QrCode
				value={ADDRESS}
				mark={STABLECOIN_ASSET_LOGOS.USDC}
				label="Address QR code"
			/>,
		);
		const svg = host.querySelector("svg") as SVGSVGElement;
		expect(svg.querySelector("svg")).not.toBeNull();
		expect(rasterize(svg)).toBe(ADDRESS);
	});

	it("decodes a long WalletConnect link under the WalletConnect mark", () => {
		const host = render(
			<QrCode value={WC_URI} mark={WALLETCONNECT_LOGO} label="Link QR code" />,
		);
		expect(rasterize(host.querySelector("svg") as SVGSVGElement)).toBe(WC_URI);
	});
});

describe("WalletRow", () => {
	it("renders an anchor that still calls onSelect when href is set", () => {
		const onSelect = vi.fn();
		const host = render(
			<WalletRow
				name="Rainbow"
				icon={null}
				detail="On this phone"
				accessibleName="Rainbow, on this phone"
				href="rainbow://wc?uri=x"
				onSelect={onSelect}
			/>,
		);
		const anchor = host.querySelector("a");
		expect(anchor?.getAttribute("href")).toBe("rainbow://wc?uri=x");
		expect(anchor?.getAttribute("aria-label")).toBe("Rainbow, on this phone");
		expect(host.querySelector("img")).toBeNull();
		expect(
			host.querySelector(".senly-checkout__wallet-initial")?.textContent,
		).toBe("R");
		anchor?.addEventListener("click", (event) => event.preventDefault());
		act(() => anchor?.click());
		expect(onSelect).toHaveBeenCalledOnce();
	});

	it("renders a button and only data:image icons as images", () => {
		const host = render(
			<WalletRow
				name="MetaMask"
				icon="https://example.com/icon.png"
				accessibleName="MetaMask, installed"
				onSelect={() => undefined}
			/>,
		);
		expect(host.querySelector("a")).toBeNull();
		expect(host.querySelector("button")).not.toBeNull();
		expect(host.querySelector("img")).toBeNull();
	});
});

describe("ProgressTrack", () => {
	it.each([
		["sent", ["done", "current", "todo"]],
		["seen", ["done", "done", "current"]],
		["final", ["done", "done", "done"]],
	] as const)("marks the stops for stage %s", (stage, states) => {
		const host = render(
			<ProgressTrack
				name="Payment progress"
				stage={stage}
				labels={{ sent: "Sent", seen: "Seen", final: "Final" }}
			/>,
		);
		const stops = [...host.querySelectorAll("li")];
		expect(stops.map((stop) => stop.dataset.state)).toEqual(states);
		expect(
			stops.map((stop) => stop.getAttribute("aria-current") === "step"),
		).toEqual(states.map((state) => state === "current"));
	});
});

describe("AddressText", () => {
	it("splits the address into the first six, middle and last six", () => {
		const host = render(<AddressText address={ADDRESS} />);
		const parts = [...(host.firstElementChild?.children ?? [])].map(
			(part) => part.textContent,
		);
		expect(parts).toEqual(["0x8ba1", ADDRESS.slice(6, -6), "4DBA72"]);
		expect(host.firstElementChild?.getAttribute("translate")).toBe("no");
	});
});

describe("CopyButton", () => {
	it("writes the value and announces the copied label politely", async () => {
		const writeText = vi.fn(() => Promise.resolve());
		vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
		const host = render(
			<CopyButton
				value={ADDRESS}
				label="Copy"
				copiedLabel="Copied"
				accessibleName="Copy address"
			/>,
		);
		const button = host.querySelector("button");
		const status = host.querySelector('[role="status"]');
		expect(button?.getAttribute("aria-label")).toBe("Copy address");
		expect(status?.getAttribute("aria-live")).toBe("polite");
		expect(status?.textContent).toBe("");
		await act(async () => {
			button?.click();
		});
		expect(writeText).toHaveBeenCalledWith(ADDRESS);
		expect(status?.textContent).toBe("Copied");
	});
});
