// @vitest-environment node
import { randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
	Checkout,
	type CheckoutPaymentOption,
	type CheckoutTransport,
	createCheckoutClient,
} from "@senly/react";
import { chromium, type Browser } from "playwright-core";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const DOCS_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const REPO_ROOT = resolve(DOCS_ROOT, "..", "..");
const REACT_ROOT = join(REPO_ROOT, "packages", "react");
const BILLING_CORE_STYLES = join(
	REPO_ROOT,
	"packages",
	"billing-core",
	"src",
	"styles.css",
);

const NONCE = randomBytes(16).toString("base64");
const STRICT_CSP = `default-src 'self'; script-src 'self' 'nonce-${NONCE}'; style-src 'self' 'nonce-${NONCE}'; frame-ancestors 'none'`;

const CHROMIUM_CANDIDATES = [
	process.env.CHROMIUM_PATH,
	"/usr/bin/chromium",
	"/usr/bin/chromium-browser",
	"/usr/bin/google-chrome",
	"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
];

function findChromium(): string | undefined {
	for (const candidate of CHROMIUM_CANDIDATES) {
		if (candidate && existsSync(candidate)) return candidate;
	}
	return undefined;
}

const OPTIONS: readonly CheckoutPaymentOption[] = [
	{
		type: "mobile_money",
		currency: "KES",
		networks: [
			{ id: "mpesa", name: "M-Pesa" },
			{ id: "airtel", name: "Airtel Money" },
		],
	},
	{
		type: "stablecoin",
		currency: "USD",
		networks: [
			{
				id: "base",
				family: "evm",
				chainId: "8453",
				name: "Base",
				feeAsset: "ETH",
				explorerName: "Basescan",
				explorerTxUrl: "https://basescan.org/tx/{tx}",
				expectedWaitSeconds: 15,
				paymentUriVerified: true,
				assets: [
					{
						symbol: "USDC",
						assetId: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
						decimals: 6,
					},
				],
				walletConnectProjectId: null,
			},
		],
	},
];

const ssrTransport: CheckoutTransport = {
	paymentOptions: async () => ({ currency: "KES", options: OPTIONS }),
	switchCurrency: async () => {},
	pay: async () => ({ nextAction: { type: "approve_on_phone" } }),
	attempt: async () => null,
	reportTransaction: async () => {},
};

const CLIENT_ENTRY = `
import { useState } from "react";
import { createRoot, hydrateRoot } from "react-dom/client";
import { Checkout, createCheckoutClient } from "@senly/react";

const NONCE = ${JSON.stringify(NONCE)};
const OPTIONS = ${JSON.stringify(OPTIONS)};

const KES_FORMAT = {
	style: "currency",
	currency: "KES",
	currencyDisplay: "code",
	maximumFractionDigits: 0,
};

const USD_FORMAT = {
	style: "currency",
	currency: "USD",
	currencyDisplay: "code",
	minimumFractionDigits: 2,
	maximumFractionDigits: 2,
};

function createTestClient() {
	let paid = false;
	return createCheckoutClient({
		initialPaymentOptions: { currency: "KES", options: OPTIONS },
		transport: {
			paymentOptions: async () => ({ currency: "KES", options: OPTIONS }),
			switchCurrency: async () => {},
			pay: async () => {
				paid = true;
				return { nextAction: { type: "approve_on_phone" } };
			},
			attempt: async () =>
				paid
					? {
							type: "mobile_money",
							id: "att_csp_01",
							stage: "succeeded",
							network: "mpesa",
							reference: "MPESA-CSP-1",
						}
					: null,
			reportTransaction: async () => {},
		},
	});
}

function App() {
	const [client] = useState(createTestClient);
	const [currency, setCurrency] = useState("KES");
	const [discounted, setDiscounted] = useState(false);
	const base = currency === "USD" ? 20 : 2500;
	const reduction = currency === "USD" ? -4 : -500;
	const total = discounted ? base + reduction : base;
	const format = currency === "USD" ? USD_FORMAT : KES_FORMAT;

	return (
		<Checkout
			merchant={{ name: "Acme" }}
			product={{ name: "Acme Pro" }}
			price={base}
			items={[{ name: "Acme Pro", amount: base }]}
			summary={[
				{ label: "Subtotal", value: base },
				{ label: "Total", value: total, emphasis: true },
			]}
			total={total}
			format={format}
			locales="en-KE"
			nonce={NONCE}
			client={client}
			onCurrencyChange={(next) => {
				if (next === "KES" || next === "USD") setCurrency(next);
			}}
			discount={
				discounted
					? { code: "SAVE20", label: "20% off", amount: reduction }
					: undefined
			}
			onApplyDiscount={(code) => {
				if (code.trim().toUpperCase() === "SAVE20") setDiscounted(true);
			}}
			onRemoveDiscount={() => setDiscounted(false)}
			defaultEmail="amina@example.co.ke"
			defaultFirstName="Amina"
			defaultLastName="Wanjiru"
			defaultPhoneNumber="0712 345 678"
		/>
	);
}

const root = document.getElementById("root");
if (root) {
	if (root.dataset.mode === "ssr") {
		hydrateRoot(root, <App />);
	} else {
		createRoot(root).render(<App />);
	}
	document.documentElement.dataset.ready = "true";
}
`;

interface ViolationRecord {
	directive: string;
	effective: string;
	blocked: string;
}

declare global {
	interface Window {
		__cspViolations?: ViolationRecord[];
	}
}

function renderDocument(mode: "client" | "ssr", body: string): string {
	return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Checkout CSP Test</title>
<link rel="stylesheet" href="/styles.css">
<script nonce="${NONCE}">
window.__cspViolations = [];
document.addEventListener("securitypolicyviolation", function (event) {
	window.__cspViolations.push({
		directive: event.violatedDirective,
		effective: event.effectiveDirective,
		blocked: event.blockedURI,
	});
});
</script>
</head>
<body>
<div id="root" data-mode="${mode}">${body}</div>
<script type="module" nonce="${NONCE}" src="/app.js"></script>
</body>
</html>`;
}

let tempDir = "";
let outDir = "";
let server: ReturnType<typeof Bun.serve> | null = null;
let browser: Browser | null = null;

beforeAll(async () => {
	tempDir = mkdtempSync(join(tmpdir(), "senly-checkout-csp-"));
	outDir = join(tempDir, "out");
	const virtualEntry = join(DOCS_ROOT, "__checkout_csp_entry__.tsx");

	const jsBuild = await Bun.build({
		entrypoints: [virtualEntry],
		files: { [virtualEntry]: CLIENT_ENTRY },
		outdir: outDir,
		target: "browser",
		format: "esm",
		naming: "app.[ext]",
	});
	if (!jsBuild.success) {
		throw new Error(`JS bundle failed: ${JSON.stringify(jsBuild.logs)}`);
	}

	const cssBuild = await Bun.build({
		entrypoints: [join(REACT_ROOT, "src", "styles.css")],
		outdir: outDir,
		external: ["@fontsource-variable/*"],
		naming: "styles.css",
		plugins: [
			{
				name: "billing-core-styles-source",
				setup(build) {
					build.onResolve(
						{ filter: /^@senly\/billing-core\/styles\.css$/ },
						() => ({ path: BILLING_CORE_STYLES }),
					);
				},
			},
		],
	});
	if (!cssBuild.success) {
		throw new Error(`CSS bundle failed: ${JSON.stringify(cssBuild.logs)}`);
	}

	const ssrClient = createCheckoutClient({
		transport: ssrTransport,
		initialPaymentOptions: { currency: "KES", options: OPTIONS },
	});
	const ssrMarkup = renderToString(
		createElement(Checkout, {
			merchant: { name: "Acme" },
			product: { name: "Acme Pro" },
			price: 2500,
			items: [{ name: "Acme Pro", amount: 2500 }],
			summary: [
				{ label: "Subtotal", value: 2500 },
				{ label: "Total", value: 2500, emphasis: true },
			],
			total: 2500,
			format: {
				style: "currency",
				currency: "KES",
				currencyDisplay: "code",
				maximumFractionDigits: 0,
			},
			locales: "en-KE",
			nonce: NONCE,
			client: ssrClient,
			onApplyDiscount: () => {},
			onRemoveDiscount: () => {},
			defaultEmail: "amina@example.co.ke",
			defaultFirstName: "Amina",
			defaultLastName: "Wanjiru",
			defaultPhoneNumber: "0712 345 678",
		}),
	);
	ssrClient.destroy();

	const clientHtml = renderDocument("client", "");
	const ssrHtml = renderDocument("ssr", ssrMarkup);

	server = Bun.serve({
		hostname: "127.0.0.1",
		port: 0,
		async fetch(request) {
			const pathname = new URL(request.url).pathname;
			const headers = {
				"Content-Security-Policy": STRICT_CSP,
				"Referrer-Policy": "no-referrer",
				"X-Frame-Options": "DENY",
			};
			if (pathname === "/") {
				return new Response(clientHtml, {
					headers: { ...headers, "Content-Type": "text/html; charset=utf-8" },
				});
			}
			if (pathname === "/ssr") {
				return new Response(ssrHtml, {
					headers: { ...headers, "Content-Type": "text/html; charset=utf-8" },
				});
			}
			const assetPath = resolve(outDir, pathname.slice(1));
			if (!assetPath.startsWith(outDir)) {
				return new Response("Not found", { status: 404, headers });
			}
			const file = Bun.file(assetPath);
			if (await file.exists()) {
				return new Response(file, { headers });
			}
			return new Response("Not found", { status: 404, headers });
		},
	});

	const shortTmp =
		tmpdir().length > 40 && existsSync("/tmp") ? "/tmp" : undefined;
	const launchOptions: Parameters<typeof chromium.launch>[0] = {
		executablePath: findChromium(),
		headless: true,
	};
	if (shortTmp) {
		launchOptions.env = { ...process.env, TMPDIR: shortTmp };
	}
	browser = await chromium.launch(launchOptions);
}, 30_000);

afterAll(async () => {
	await browser?.close();
	server?.stop(true);
	if (tempDir) rmSync(tempDir, { recursive: true, force: true });
});

describe("Checkout under strict CSP without unsafe-inline", () => {
	it("mounts, updates AnimatedNumber, switches methods and completes payment with zero CSP violations", async () => {
		if (!browser || !server) throw new Error("CSP test harness failed to boot");
		const page = await browser.newPage();
		const pageErrors: string[] = [];
		const cspConsoleErrors: string[] = [];
		page.on("pageerror", (error) => pageErrors.push(error.message));
		page.on("console", (message) => {
			if (
				message.type() === "error" &&
				message.text().includes("Content Security Policy")
			) {
				cspConsoleErrors.push(message.text());
			}
		});

		try {
			await page.goto(`http://127.0.0.1:${server.port}/`, {
				waitUntil: "networkidle",
			});
			await page.waitForFunction(
				() => document.documentElement.dataset.ready === "true",
			);

			const styledRadius = await page.evaluate(() => {
				const card = document.querySelector(".senly-checkout");
				return card ? getComputedStyle(card).borderRadius : "";
			});
			expect(styledRadius).not.toBe("0px");

			await page.getByRole("button", { name: "Add discount code" }).click();
			await page.getByPlaceholder("Discount code").fill("SAVE20");
			await page.getByRole("button", { name: "Apply", exact: true }).click();
			await page.getByText("SAVE20").waitFor();

			await page.getByRole("combobox", { name: "Network" }).click();
			await page.getByRole("option", { name: "M-Pesa" }).click();

			await page.getByText("Stablecoins (USD)").click();
			await page.getByRole("radio", { name: "USDC" }).waitFor();

			await page.getByText("Mobile money (KES)").click();
			await page.getByRole("button", { name: "Pay", exact: true }).click();
			await page.getByRole("heading", { name: "Payment successful" }).waitFor();
			await page.getByText("MPESA-CSP-1").waitFor();

			const violations = await page.evaluate(
				() => window.__cspViolations ?? [],
			);

			expect(violations).toEqual([]);
			expect(pageErrors).toEqual([]);
			expect(cspConsoleErrors).toEqual([]);

			const blockedByPolicy = await page.evaluate(async () => {
				const list = window.__cspViolations ?? [];
				const before = list.length;
				const badStyle = document.createElement("style");
				badStyle.textContent = "body { outline: 1px solid red; }";
				document.head.append(badStyle);
				await new Promise((resolveDelay) => setTimeout(resolveDelay, 50));
				return (window.__cspViolations ?? []).slice(before);
			});
			expect(blockedByPolicy.length).toBeGreaterThan(0);
			expect(blockedByPolicy[0]?.effective).toMatch(/^style-src/);
		} finally {
			await page.close();
		}
	}, 30_000);

	it("hydrates SSR Checkout with nonced AnimatedNumber style tags under strict script-src and style-src-elem", async () => {
		if (!browser || !server) throw new Error("CSP test harness failed to boot");
		const page = await browser.newPage();
		const pageErrors: string[] = [];
		page.on("pageerror", (error) => pageErrors.push(error.message));

		try {
			await page.goto(`http://127.0.0.1:${server.port}/ssr`, {
				waitUntil: "networkidle",
			});
			await page.waitForFunction(
				() => document.documentElement.dataset.ready === "true",
			);

			const unexpectedInlineStyles = await page.evaluate(() => {
				const root = document.querySelector(".senly-checkout");
				if (!root) return ["missing .senly-checkout"];
				const offending: string[] = [];
				for (const el of root.querySelectorAll("[style]")) {
					const isBaseUiHiddenInput =
						el.tagName === "INPUT" &&
						el.getAttribute("aria-hidden") === "true" &&
						el.getAttribute("tabindex") === "-1";
					if (!isBaseUiHiddenInput) {
						offending.push(
							`${el.tagName.toLowerCase()}.${el.className || "(none)"}`,
						);
					}
				}
				return offending;
			});
			expect(unexpectedInlineStyles).toEqual([]);

			const hiddenInputRect = await page.evaluate(() => {
				const input = document.querySelector(
					'.senly-checkout input[aria-hidden="true"][tabindex="-1"]',
				);
				if (!input) return null;
				const rect = input.getBoundingClientRect();
				return { width: rect.width, height: rect.height };
			});
			expect(hiddenInputRect).not.toBeNull();
			expect(hiddenInputRect?.width ?? 999).toBeLessThanOrEqual(1);
			expect(hiddenInputRect?.height ?? 999).toBeLessThanOrEqual(1);

			await page.getByRole("button", { name: "Pay", exact: true }).click();
			await page.getByRole("heading", { name: "Payment successful" }).waitFor();
			await page.getByText("MPESA-CSP-1").waitFor();

			const violations = await page.evaluate(
				() => window.__cspViolations ?? [],
			);

			const nonAttrViolations = violations.filter(
				(entry) => entry.effective !== "style-src-attr",
			);
			expect(nonAttrViolations).toEqual([]);
			expect(pageErrors).toEqual([]);
		} finally {
			await page.close();
		}
	}, 30_000);
});
