import { type Browser, describe, test, type WebApp } from "@e2e-dev/web";
import { expect, type Screen } from "e2e";

const FRAMEWORKS = ["react", "vue", "svelte"] as const;
const ON_CHROMIUM = (process.env.E2E_BROWSER ?? "chromium") === "chromium";
const PAY_LABEL = "Pay 10.354213 USDC";
const PROJECT_ID = "senly-fixture-project";

type WebBrowser = Browser;
type WebScreen = Screen;

declare global {
	interface Window {
		__walletSteps?: string[];
	}
}

type RowState = { name: string | null; tag: string; href: string | null };

async function walletRows(browser: WebBrowser): Promise<RowState[]> {
	return browser.evaluate<RowState[]>(() =>
		[
			...document.querySelectorAll<HTMLElement>(".senly-checkout__wallet-row"),
		].map((row) => ({
			name: row.getAttribute("aria-label"),
			tag: row.tagName,
			href: row.getAttribute("href"),
		})),
	);
}

async function rowNames(browser: WebBrowser): Promise<(string | null)[]> {
	return (await walletRows(browser)).map((row) => row.name);
}

async function qrCount(browser: WebBrowser): Promise<number> {
	return browser.evaluate(
		() => document.querySelectorAll('.senly-checkout svg[role="img"]').length,
	);
}

async function emulatePhone(browser: WebBrowser) {
	await browser.addInitScript(() => {
		const original = window.matchMedia.bind(window);
		window.matchMedia = (query: string) => {
			if (query !== "(hover: none) and (pointer: coarse)")
				return original(query);
			const list: MediaQueryList = {
				matches: true,
				media: query,
				onchange: null,
				addListener: () => undefined,
				removeListener: () => undefined,
				addEventListener: () => undefined,
				removeEventListener: () => undefined,
				dispatchEvent: () => false,
			};
			return list;
		};
	});
}

async function recordSteps(browser: WebBrowser) {
	await browser.addInitScript(() => {
		const steps: string[] = [];
		window.__walletSteps = steps;
		new MutationObserver(() => {
			const step = document
				.querySelector(".senly-checkout__stablecoin")
				?.getAttribute("data-step");
			if (step && steps.at(-1) !== step) steps.push(step);
		}).observe(document, {
			subtree: true,
			childList: true,
			attributes: true,
			attributeFilter: ["data-step"],
		});
	});
}

async function fillContactDetails(
	app: WebApp,
	browser: WebBrowser,
	screen: WebScreen,
	path: string,
) {
	await app.open(path);
	await expect(
		screen.getByRole("heading", "Choose token and network"),
	).toBeVisible();
	await browser.locator('input[type="email"]').fill("ada@example.com");
	await browser.locator('input[autocomplete="given-name"]').fill("Ada");
	await browser.locator('input[autocomplete="family-name"]').fill("Lovelace");
}

async function reserve(
	app: WebApp,
	browser: WebBrowser,
	screen: WebScreen,
	path: string,
) {
	await fillContactDetails(app, browser, screen, path);
	await screen.getByRole("button", "Continue").tap();
	await expect(screen.getByRole("heading", PAY_LABEL)).toBeVisible();
}

async function connectInjected(screen: WebScreen) {
	await screen.getByRole("button", "Connect wallet").tap();
	await expect(screen.getByRole("heading", "Connect a wallet")).toBeVisible();
	await screen.getByRole("button", "MetaMask, installed").tap();
	await expect(screen.getByRole("heading", "Review and pay")).toBeVisible();
}

async function connectWalletConnect(screen: WebScreen) {
	await screen.getByRole("button", "Connect wallet").tap();
	await screen.getByRole("button", "Other wallets").tap();
	await expect(screen.getByRole("heading", "Review and pay")).toBeVisible();
}

async function paysThroughToReceipt(browser: WebBrowser, screen: WebScreen) {
	await screen.getByRole("button", PAY_LABEL).tap();
	await expect(screen.getByRole("link", "View on Basescan")).toBeVisible({
		timeout: 20_000,
	});
	const txId = await browser.evaluate(() => {
		const href =
			document
				.querySelector<HTMLAnchorElement>("a.senly-checkout__success-link")
				?.getAttribute("href") ?? "";
		return href.replace("https://basescan.org/tx/", "");
	});
	expect(txId).toMatch(/^0x[0-9a-f]{64}$/);
	const receipt = await browser.evaluate(async (hash) => {
		const response = await fetch("/anvil", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({
				jsonrpc: "2.0",
				id: 1,
				method: "eth_getTransactionReceipt",
				params: [hash],
			}),
		});
		const body: { result: { status: string } | null } = await response.json();
		return body.result?.status ?? null;
	}, txId);
	expect(receipt).toBe("0x1");
	const fixture = await browser.evaluate(() => ({
		stage: window.__checkoutFixture?.attemptStage() ?? null,
		payKeys: window.__checkoutFixture?.payKeys ?? [],
		reported: window.__checkoutFixture?.reportedTransactions ?? [],
	}));
	expect(fixture.stage).toBe("succeeded");
	expect(fixture.payKeys).toHaveLength(1);
	expect(fixture.reported).toEqual([txId]);
}

describe("Checkout wallet path on anvil", () => {
	for (const framework of FRAMEWORKS) {
		test(`${framework}: loading ring follows the wallet color on Solana`, async ({
			app,
			browser,
			screen,
		}) => {
			await reserve(
				app,
				browser,
				screen,
				`/${framework}?scenario=stablecoins&family=solana&wallets=colors`,
			);
			await screen.getByRole("button", "Connect wallet").tap();
			for (const [name, color] of [
				["Solflare", "rgb(238, 218, 15)"],
				["Sample", "rgb(0, 187, 102)"],
			] as const) {
				await screen.getByRole("button", `${name}, installed`).tap();
				await expect
					.poll(() =>
						browser.evaluate(() => {
							const arc = document.querySelector(
								".senly-checkout__connecting-arc",
							);
							return arc && getComputedStyle(arc).stroke;
						}),
					)
					.toBe(color);
				await screen.getByRole("button", "Back").tap();
			}
		});

		test(`${framework}: keeps the selected network visible during a slow reservation`, async ({
			app,
			browser,
			screen,
		}) => {
			await fillContactDetails(
				app,
				browser,
				screen,
				`/${framework}?scenario=usd&injected=1&walletconnect=simulated&reservation=slow`,
			);
			await screen.getByText("Polygon").tap();
			await screen.getByRole("button", "Continue").tap();
			const pending = screen.getByRole("button", "Reserving amount…");
			await expect(pending).toBeVisible();
			await expect(pending).toHaveAttribute("data-pending");
			await expect(pending).toBeDisabled();
			await expect(screen.getByText("Polygon")).toBeVisible();
			await expect(screen.getByRole("radio", "Polygon")).toBeChecked();
			await expect(screen.getByRole("button", "Connect wallet")).toBeVisible();
		});

		test(`${framework}: shows the Base USDC shortfall before payment and keeps Pay available`, async ({
			app,
			browser,
			screen,
		}) => {
			await reserve(
				app,
				browser,
				screen,
				`/${framework}?scenario=usd&injected=1&walletconnect=simulated&balance=low`,
			);
			await connectInjected(screen);
			await expect(
				screen.getByText("4.354213 more USDC needed on Base"),
			).toBeVisible();
			await expect(
				screen.getByText("This wallet holds 6 USDC. Add funds before paying."),
			).toBeVisible();
			const link = screen.getByRole("link", /View funding options/);
			await expect(link).toBeVisible();
			await expect(link).toHaveAttribute("href", "https://example.com/fund");
			await expect(screen.getByRole("button", PAY_LABEL)).toBeEnabled();
			const requests = await browser.evaluate(
				() => window.__checkoutFixture?.walletRequests ?? [],
			);
			expect(requests).toContain("eth_call");
			expect(requests).not.toContain("eth_sendTransaction");
		});

		test(`${framework}: shows the portal invoice shortfall and merchant funding link`, async ({
			app,
			screen,
		}) => {
			await app.open(
				`/portal/${framework}?portal=stablecoin&injected=1&walletconnect=simulated&balance=low`,
			);
			await screen.getByRole("button", "Pay now, invoice ACME-0042").tap();
			await screen.getByRole("button", "Continue").tap();
			await connectInjected(screen);
			await expect(
				screen.getByText("28.8 more USDC needed on Base"),
			).toBeVisible();
			await expect(
				screen.getByRole("link", /View funding options/),
			).toHaveAttribute("href", "https://example.com/fund");
			await expect(
				screen.getByRole("button", "Pay 34.800000 USDC"),
			).toBeEnabled();
		});

		test(`${framework}: pays USD 10.35 from an EIP-6963 wallet backed by anvil through to the receipt`, async ({
			app,
			browser,
			screen,
		}) => {
			test.skip(!ON_CHROMIUM, "the anvil payment runs on Chromium");
			await reserve(
				app,
				browser,
				screen,
				`/${framework}?scenario=usd&injected=1&walletconnect=simulated`,
			);
			await connectInjected(screen);
			await paysThroughToReceipt(browser, screen);
			const requests = await browser.evaluate(
				() => window.__checkoutFixture?.walletRequests ?? [],
			);
			expect(requests).toEqual(["eth_sendTransaction"]);
		});

		test(`${framework}: pays USD 10.35 through a simulated WalletConnect session on anvil with the server's project id`, async ({
			app,
			browser,
			screen,
		}) => {
			test.skip(!ON_CHROMIUM, "the anvil payment runs on Chromium");
			await reserve(
				app,
				browser,
				screen,
				`/${framework}?scenario=usd&walletconnect=simulated`,
			);
			await connectWalletConnect(screen);
			await paysThroughToReceipt(browser, screen);
			const log = await browser.evaluate(() => ({
				projectIds: window.__checkoutFixture?.walletConnectProjectIds ?? [],
				requests: window.__checkoutFixture?.walletConnectRequests ?? [],
			}));
			expect(log.projectIds).toEqual([PROJECT_ID]);
			expect(log.requests).toEqual(["eth_sendTransaction"]);
		});

		test(`${framework}: leaving Checkout disconnects the wallet and stops watching it`, async ({
			app,
			browser,
			screen,
		}) => {
			const other = framework === "react" ? "Vue" : "React";
			await reserve(
				app,
				browser,
				screen,
				`/${framework}?scenario=usd&injected=1&walletconnect=simulated`,
			);
			await connectInjected(screen);
			const watching = await browser.evaluate(
				() => window.__checkoutFixture?.openWalletListeners() ?? 0,
			);
			expect(watching).toBeGreaterThan(0);
			await screen.getByRole("button", other).tap();
			await expect
				.poll(() =>
					browser.evaluate(
						() => window.__checkoutFixture?.openWalletListeners() ?? -1,
					),
				)
				.toBe(0);

			await browser.evaluate(() => {
				sessionStorage.clear();
				return null;
			});
			await reserve(
				app,
				browser,
				screen,
				`/${framework}?scenario=usd&walletconnect=simulated`,
			);
			await connectWalletConnect(screen);
			await screen.getByRole("button", other).tap();
			await expect
				.poll(() =>
					browser.evaluate(() => ({
						disconnects:
							window.__checkoutFixture?.walletConnectDisconnects() ?? 0,
						watches: window.__checkoutFixture?.walletConnectOpenWatches() ?? -1,
					})),
				)
				.toEqual({ disconnects: 1, watches: 0 });
		});
	}

	for (const failure of ["throw", "abort"] as const) {
		test(`react: a wallet send that ends with ${failure} after signing waits for the network, offers no Pay or self-confirm, then expires`, async ({
			app,
			browser,
			screen,
		}) => {
			test.skip(!ON_CHROMIUM, "the unknown-outcome path runs on Chromium");
			await recordSteps(browser);
			await reserve(
				app,
				browser,
				screen,
				`/react?scenario=usd&injected=1&send=${failure}`,
			);
			await connectInjected(screen);
			await screen.getByRole("button", PAY_LABEL).tap();
			await expect(
				screen.getByRole("heading", "Checking for payment on Base"),
			).toBeVisible();
			await expect
				.poll(() =>
					browser.evaluate(() =>
						[
							...document.querySelectorAll<HTMLElement>(
								".senly-checkout__stablecoin button:not(.senly-checkout__stablecoin-back), .senly-checkout__pay",
							),
						].map((button) => button.textContent ?? ""),
					),
				)
				.toEqual([]);

			const state = await browser.evaluate(() => ({
				steps: window.__walletSteps ?? [],
				reported: window.__checkoutFixture?.reportedTransactions ?? [],
				payKeys: window.__checkoutFixture?.payKeys ?? [],
				requests: window.__checkoutFixture?.walletRequests ?? [],
				text: document.body.textContent ?? "",
			}));
			const awaiting = state.steps.indexOf("awaiting_signature");
			expect(awaiting).toBeGreaterThanOrEqual(0);
			expect(state.steps.slice(awaiting + 1)).toEqual(["submitted"]);
			expect(state.reported).toEqual([]);
			expect(state.payKeys).toHaveLength(1);
			expect(state.requests).toEqual(["eth_sendTransaction"]);
			expect(state.text).toContain(
				"The wallet may have already sent the payment. Checkout will update automatically when the payment appears on Base. Do not pay again.",
			);
			expect(state.text).not.toMatch(
				/I (have )?sent|Confirm (the )?(payment|transfer|sending wallet)/i,
			);

			await browser.evaluate(() => {
				window.__checkoutFixture?.updateAttempt({
					expiresAt: new Date(Date.now() - 60_000).toISOString(),
				});
				return null;
			});
			await expect(
				screen.getByRole("heading", "Amount no longer reserved"),
			).toBeVisible({ timeout: 10_000 });
			await expect(screen.getByRole("button", "Start again")).toBeVisible();
			const after = await browser.evaluate(() => ({
				payKeys: window.__checkoutFixture?.payKeys ?? [],
				requests: window.__checkoutFixture?.walletRequests ?? [],
			}));
			expect(after.payKeys).toHaveLength(1);
			expect(after.requests).toEqual(["eth_sendTransaction"]);
		});
	}
});

describe("Checkout wallet list in every browser", () => {
	for (const framework of FRAMEWORKS) {
		for (const count of [0, 1, 3] as const) {
			test(`${framework}: lists ${count} announced wallets and the WalletConnect row`, async ({
				app,
				browser,
				screen,
			}) => {
				await reserve(
					app,
					browser,
					screen,
					`/${framework}?scenario=usd&injected=${count}&walletconnect=simulated`,
				);
				await screen.getByRole("button", "Connect wallet").tap();
				await expect(screen.getByRole("button", "Other wallets")).toBeVisible();
				const expected = {
					0: [],
					1: ["MetaMask, installed"],
					3: [
						"Coinbase Wallet, installed",
						"MetaMask, installed",
						"Rabby, installed",
					],
				}[count];
				expect(await rowNames(browser)).toEqual([...expected, "Other wallets"]);
			});
		}
	}

	test("react: sends no request to another host while no WalletConnect row is pressed", async ({
		app,
		browser,
		screen,
	}) => {
		const foreign: string[] = [];
		await browser.route("**/*", async (route) => {
			const url = new URL(route.request.url);
			if (url.host !== "127.0.0.1:4310") foreign.push(url.href);
			await route.continue();
		});
		await reserve(app, browser, screen, "/react?scenario=usd&injected=1");
		await screen.getByRole("button", "Connect wallet").tap();
		await expect(screen.getByRole("button", "Other wallets")).toBeVisible();
		const resources = await browser.evaluate(() =>
			performance
				.getEntriesByType("resource")
				.map((entry) => entry.name)
				.filter((name) => new URL(name).origin !== window.location.origin),
		);
		expect(resources).toEqual([]);
		expect(foreign).toEqual([]);
	});
});

describe("Checkout wallet path on a phone in every browser", () => {
	for (const framework of FRAMEWORKS) {
		test(`${framework}: lists the phone rows in the fixed order with no QR until Pay from another device`, async ({
			app,
			browser,
			screen,
		}) => {
			await emulatePhone(browser);
			await reserve(
				app,
				browser,
				screen,
				`/${framework}?scenario=usd&walletconnect=simulated&paymentUri=verified`,
			);
			await expect
				.poll(() => rowNames(browser))
				.toEqual([
					"Open in MetaMask",
					"Send from a wallet on this phone",
					"Another wallet, through WalletConnect",
					"Copy amount and address",
					"Pay from another device",
				]);
			const rows = await walletRows(browser);
			expect(rows[0]?.tag).toBe("A");
			expect(rows[0]?.href).toMatch(/^https:\/\/link\.metamask\.io\/dapp\//);
			expect(rows[1]?.tag).toBe("A");
			expect(rows[1]?.href).toMatch(
				/^ethereum:0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913@8453\/transfer\?/,
			);
			expect(await qrCount(browser)).toBe(0);

			await screen.getByRole("button", "Copy amount and address").tap();
			await expect(
				screen.getByRole("heading", "Send 10.354213 USDC"),
			).toBeVisible();
			expect(await qrCount(browser)).toBe(0);
			await screen.getByRole("button", "Pay from another device").tap();
			await expect.poll(() => qrCount(browser)).toBeGreaterThan(0);
		});

		test(`${framework}: opens the WalletConnect pairing rows as app links and keeps the phone list after a reload while connecting`, async ({
			app,
			browser,
			screen,
		}) => {
			await emulatePhone(browser);
			await reserve(
				app,
				browser,
				screen,
				`/${framework}?scenario=usd&walletconnect=simulated&paymentUri=verified&pairing=hold`,
			);
			await screen
				.getByRole("button", "Another wallet, through WalletConnect")
				.tap();
			await expect
				.poll(() => rowNames(browser))
				.toEqual(["Open Trust Wallet", "Other wallet"]);
			const pairing = await walletRows(browser);
			expect(pairing.map((row) => row.tag)).toEqual(["A", "A"]);
			expect(pairing[0]?.href).toBe(
				"https://link.trustwallet.com/wc?uri=wc%3Asimulated",
			);
			expect(pairing[1]?.href).toMatch(/^wc:/);
			expect(
				await browser.evaluate(
					() => window.__checkoutFixture?.walletConnectProjectIds ?? [],
				),
			).toEqual([PROJECT_ID]);

			await browser.reload();
			await expect(screen.getByRole("heading", PAY_LABEL)).toBeVisible();
			await expect
				.poll(() => rowNames(browser))
				.toEqual([
					"Open in MetaMask",
					"Send from a wallet on this phone",
					"Another wallet, through WalletConnect",
					"Copy amount and address",
					"Pay from another device",
				]);
			await expect(
				browser.locator(".senly-checkout__amount-card-value"),
			).toHaveText("10.354213 USDC");
		});
	}
});

describe("Checkout without wallets", () => {
	for (const framework of FRAMEWORKS) {
		test(`${framework}: renders only the manual path when no wallets are passed`, async ({
			app,
			browser,
			screen,
		}) => {
			await app.open(`/${framework}?scenario=usd&wallets=none`);
			await browser.locator('input[type="email"]').fill("ada@example.com");
			await browser.locator('input[autocomplete="given-name"]').fill("Ada");
			await browser
				.locator('input[autocomplete="family-name"]')
				.fill("Lovelace");
			await screen.getByRole("button", "Continue").tap();
			await expect(
				screen.getByRole("heading", "Send 10.354213 USDC"),
			).toBeVisible();
			const controls = await browser.evaluate(() => ({
				rows: document.querySelectorAll(".senly-checkout__wallet-row").length,
				text: document.body.textContent ?? "",
			}));
			expect(controls.rows).toBe(0);
			expect(controls.text).not.toContain("Connect wallet");
			expect(controls.text).not.toContain("WalletConnect");
		});
	}
});
