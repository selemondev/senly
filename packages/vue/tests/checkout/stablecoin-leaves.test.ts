// @vitest-environment happy-dom
import {
	STABLECOIN_ASSET_LOGOS,
	WALLETCONNECT_LOGO,
} from "@senly/billing-core";
import { flushPromises } from "@vue/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type App, createApp, h, type VNode } from "vue";

import AddressText from "../../src/components/checkout/stablecoin/AddressText";
import CopyButton from "../../src/components/checkout/stablecoin/CopyButton";
import ProgressTrack from "../../src/components/checkout/stablecoin/ProgressTrack";
import QrCode from "../../src/components/checkout/stablecoin/QrCode";
import { WalletRow } from "../../src/components/checkout/stablecoin/WalletRow";
import { decodeQr } from "./qr";

const WC_URI =
	"wc:7f6e504bfad60b485450578e05678ed3e8e8c4751d3c6160be17160d63ec90f9@2?relay-protocol=irn&symKey=587d5484ce2a2a6ee3ba1962fdd7e8588e06200c46823bd18fbd67def96ad303&expiryTimestamp=1705591515";
const ADDRESS = "0x8ba1f109551bD432803012645Ac136ddd64DBA72";

let root: App | null = null;

function render(node: VNode): HTMLElement {
	const host = document.createElement("div");
	document.body.append(host);
	root = createApp({ render: () => node });
	root.mount(host);
	return host;
}

afterEach(() => {
	root?.unmount();
	root = null;
	document.body.innerHTML = "";
	vi.unstubAllGlobals();
});

function querySvg(host: HTMLElement): SVGSVGElement {
	const svg = host.querySelector<SVGSVGElement>("svg");
	if (!svg) throw new Error("expected an svg element");
	return svg;
}

describe("QrCode", () => {
	it("decodes an address without a mark", () => {
		const host = render(
			h(QrCode, { value: ADDRESS, label: "Address QR code" }),
		);
		const svg = querySvg(host);
		expect(svg.getAttribute("role")).toBe("img");
		expect(svg.getAttribute("aria-label")).toBe("Address QR code");
		expect(decodeQr(svg)).toBe(ADDRESS);
	});

	it("decodes an address under a solid centred mark", () => {
		const host = render(
			h(QrCode, {
				value: ADDRESS,
				mark: STABLECOIN_ASSET_LOGOS.USDC,
				label: "Address QR code",
			}),
		);
		const svg = querySvg(host);
		expect(svg.querySelector("svg")).not.toBeNull();
		expect(decodeQr(svg)).toBe(ADDRESS);
	});

	it("decodes a long WalletConnect link under the WalletConnect mark", () => {
		const host = render(
			h(QrCode, {
				value: WC_URI,
				mark: WALLETCONNECT_LOGO,
				label: "Link QR code",
			}),
		);
		expect(decodeQr(querySvg(host))).toBe(WC_URI);
	});
});

describe("WalletRow", () => {
	it("renders an anchor that still calls onSelect when href is set", () => {
		const onSelect = vi.fn();
		const host = render(
			h(WalletRow, {
				name: "Rainbow",
				icon: null,
				detail: "On this phone",
				accessibleName: "Rainbow, on this phone",
				href: "rainbow://wc?uri=x",
				onSelect,
			}),
		);
		const anchor = host.querySelector("a");
		expect(anchor?.getAttribute("href")).toBe("rainbow://wc?uri=x");
		expect(anchor?.getAttribute("aria-label")).toBe("Rainbow, on this phone");
		expect(host.querySelector("img")).toBeNull();
		expect(
			host.querySelector(".senly-checkout__wallet-initial")?.textContent,
		).toBe("R");
		anchor?.addEventListener("click", (event) => event.preventDefault());
		anchor?.click();
		expect(onSelect).toHaveBeenCalledOnce();
	});

	it("renders a button and only data:image icons as images", () => {
		const host = render(
			h(WalletRow, {
				name: "MetaMask",
				icon: "https://example.com/icon.png",
				accessibleName: "MetaMask, installed",
				onSelect: () => undefined,
			}),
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
			h(ProgressTrack, {
				stage,
				labels: { sent: "Sent", seen: "Seen", final: "Final" },
			}),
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
		const host = render(h(AddressText, { address: ADDRESS }));
		const parts = [...(host.firstElementChild?.children ?? [])].map(
			(part) => part.textContent,
		);
		expect(parts).toEqual([
			"0x8ba1",
			"f109551bD432803012645Ac136ddd6",
			"4DBA72",
		]);
		expect(host.firstElementChild?.getAttribute("translate")).toBe("no");
	});
});

describe("CopyButton", () => {
	it("writes the value and announces the copied label politely", async () => {
		const writeText = vi.fn(() => Promise.resolve());
		vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
		const host = render(
			h(CopyButton, {
				value: ADDRESS,
				label: "Copy",
				copiedLabel: "Copied",
				accessibleName: "Copy address",
			}),
		);
		const button = host.querySelector("button");
		const status = host.querySelector('[role="status"]');
		expect(button?.getAttribute("aria-label")).toBe("Copy address");
		expect(status?.getAttribute("aria-live")).toBe("polite");
		expect(status?.textContent).toBe("");
		button?.click();
		await flushPromises();
		expect(writeText).toHaveBeenCalledWith(ADDRESS);
		expect(status?.textContent).toBe("Copied");
	});
});
