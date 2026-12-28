import { describe, test } from "@e2e-dev/web";
import { expect } from "e2e";

const FRAMEWORKS = ["react", "vue", "svelte"] as const;
const WIDTHS = [320, 390, 1440] as const;
const THEMES = ["light", "dark"] as const;

type HorizontalMetrics = {
	scrollWidth: number;
	innerWidth: number;
};

describe("Mobile payment contract", () => {
	for (const framework of FRAMEWORKS) {
		test(`${framework}: resumes hosted checkout after a redirect without submitting again`, async ({
			app,
			browser,
			screen,
		}) => {
			await app.open(`/${framework}?wallets=none&scenario=hosted-return`);
			await expect(screen.getByText("RETURN-0042")).toBeVisible();
			expect(
				await browser.evaluate(
					() =>
						Array.from(document.querySelectorAll("dt"))
							.find((field) => field.textContent?.trim() === "Paid with")
							?.nextElementSibling?.textContent?.trim() ?? null,
				),
			).toBe("Card");
			expect(
				await browser.evaluate(
					() => window.__checkoutFixture?.payKeys.length ?? null,
				),
			).toBe(0);
		});
		test(`${framework}: hosted checkout uses the same Pay button and waits for confirmation`, async ({
			app,
			browser,
			screen,
		}) => {
			await app.open(`/${framework}?wallets=none&scenario=hosted`);
			await browser.locator('input[type="email"]').fill("amina@example.test");
			await browser.locator('input[autocomplete="given-name"]').fill("Amina");
			await browser
				.locator('input[autocomplete="family-name"]')
				.fill("Wanjiru");
			await screen.getByRole("radio", "Card").tap();
			const payments = () =>
				browser.evaluate(
					() => window.__checkoutFixture?.payKeys.length ?? null,
				);
			expect(await payments()).toBe(0);
			await screen.getByRole("button", "Pay").tap();
			await expect(screen.getByText("CARD-0042")).toBeVisible();
			expect(await payments()).toBe(1);
		});
		test(`${framework}: portal shows how to start a renewal payment`, async ({
			app,
			browser,
			screen,
		}) => {
			await app.open(`/portal/${framework}`);
			await expect(
				screen.getByText(
					"Select Pay at checkout to send the M-Pesa prompt to +254 7** *** 678.",
					{ exact: false },
				),
			).toBeVisible();
			const button = (name: string) => screen.getByRole("button", name);
			await button("Payment methods").tap();
			await button("Make default").tap();
			await expect(screen.getByRole("region", "M-Pesa")).toContainText(
				/321\s*Default/,
			);
			await button("Invoices").tap();
			const pay = button("Pay now, invoice ACME-0042");
			await expect(pay).toBeVisible();
			for (const width of [320, 390, 768, 1440]) {
				await browser.setViewport({ width, height: 900 });
				const fits = await browser.evaluate(() => {
					const scroller = document.querySelector(
						".senly-customer-portal__invoice-scroll",
					);
					return scroller && scroller.scrollWidth <= scroller.clientWidth;
				});
				expect(fits, `Invoice should fit at ${width}px`).toBe(true);
			}
			await pay.tap();
			await expect(screen.getByRole("radio", /M-PESA.*321/)).toBeChecked();
			await button("Pay").tap();
			await expect(screen.getByText("QAB1234567")).toBeVisible();
			await button("Continue").tap();
			await expect(pay).toBeHidden();
		});
		test(`${framework}: pays a portal invoice with a different phone number`, async ({
			app,
			browser,
			screen,
		}) => {
			await app.open(`/portal/${framework}`);
			await screen.getByRole("button", "Pay now, invoice ACME-0042").tap();
			await screen.getByRole("radio", "Mobile money").tap();
			await browser.locator('input[autocomplete="tel"]').fill("0708000001");
			await screen.getByRole("button", "Pay").tap();
			await expect(screen.getByText("QAB1234567")).toBeVisible();
		});
		test(`${framework}: renewal waits for Pay before using saved details`, async ({
			app,
			browser,
			screen,
		}) => {
			await app.open(`/${framework}?wallets=none&scenario=renewal`);
			await expect(screen.getByText("07••••5678")).toBeVisible();
			await expect(screen.getByText("A••• W••• · a•••@•••")).toBeVisible();
			const payments = () =>
				browser.evaluate(
					() => window.__checkoutFixture?.payKeys.length ?? null,
				);
			expect(await payments()).toBe(0);
			await screen.getByRole("button", "Pay").tap();
			await expect(screen.getByText("QAB1234567")).toBeVisible();
			expect(await payments()).toBe(1);
		});
		test(`${framework}: validates a mobile payment and polls until receipt`, async ({
			app,
			browser,
			screen,
		}) => {
			await app.open(`/${framework}?wallets=none`);
			await browser.locator('input[type="email"]').fill("amina@example.test");
			await browser.locator('input[autocomplete="given-name"]').fill("Amina");
			await browser
				.locator('input[autocomplete="family-name"]')
				.fill("Wanjiru");
			const phone = browser.locator('input[autocomplete="tel"]');
			await phone.fill("000");
			await screen.getByRole("button", "Pay").tap();
			await expect
				.poll(() =>
					browser.evaluate(
						() =>
							document
								.querySelector('input[autocomplete="tel"]')
								?.getAttribute("aria-invalid") ?? null,
					),
				)
				.toBe("true");
			await phone.fill("0712345678");
			await screen.getByRole("button", "Pay").tap();
			await expect(screen.getByText("QAB1234567")).toBeVisible();
		});
	}
});

describe("Checkout stablecoin manual pay flow", () => {
	for (const framework of FRAMEWORKS) {
		test(`${framework}: walks through manual stablecoin pay with QR, fake tx_id resilience, delayed pause, and receipt`, async ({
			app,
			browser,
			screen,
		}) => {
			await browser.setViewport({ width: 1440, height: 900 });
			await app.open(`/${framework}?wallets=none`);

			await expect(screen.getByText("Mobile money (KES)")).toBeVisible();
			await expect(screen.getByText("Stablecoins (USD)")).toBeVisible();

			await screen.getByText("Stablecoins (USD)").tap();
			await expect(
				screen.getByRole("heading", "Choose token and network"),
			).toBeVisible();
			await expect(screen.getByText("Network fee paid in ETH.")).toBeVisible();

			await expect
				.poll(() =>
					browser.evaluate(
						() => document.querySelectorAll('input[autocomplete="tel"]').length,
					),
				)
				.toBe(0);

			await screen.getByText("Polygon").tap();
			await expect(screen.getByText("Network fee paid in POL.")).toBeVisible();
			await screen.getByText("Base").tap();
			await expect(screen.getByText("Network fee paid in ETH.")).toBeVisible();

			await browser.locator('input[type="email"]').fill("ada@example.com");
			await browser.locator('input[autocomplete="given-name"]').fill("Ada");
			await browser
				.locator('input[autocomplete="family-name"]')
				.fill("Lovelace");

			await screen.getByRole("button", "Continue").tap();
			await expect(
				screen.getByRole("heading", "Send 10.354213 USDC"),
			).toBeVisible();
			await expect(
				browser.locator(".senly-checkout__amount-card-value"),
			).toHaveText("10.354213 USDC");
			await expect(
				browser.locator(".senly-checkout__amount-card-fiat"),
			).toHaveText("USD 10.35");
			await expect(
				browser.locator(".senly-checkout__amount-card-countdown"),
			).toContainText("Amount reserved for");
			await expect(
				browser.locator(
					'svg[role="img"][aria-label="QR code for the Base address"]',
				),
			).toBeVisible();

			const pageText = await browser.evaluate(
				() => document.body.textContent ?? "",
			);
			expect(pageText).not.toMatch(/\bquote\b|exchange rate/i);
			expect(pageText).not.toContain("Approve the payment on your phone");

			await screen.getByRole("button", "Enter a transaction ID").tap();
			await browser
				.locator(".senly-checkout__stablecoin-txid input")
				.fill("0xmadeup_fake_tx_id");
			await screen.getByRole("button", "Submit").tap();

			await expect(
				screen.getByRole("heading", "Send 10.354213 USDC"),
			).toBeVisible();
			const progressCount = await browser.evaluate(
				() => document.querySelectorAll(".senly-checkout__progress").length,
			);
			expect(progressCount).toBe(0);

			await browser.evaluate(() => {
				window.__checkoutFixture?.updateAttempt({ networkDelayed: true });
				return null;
			});
			await expect(screen.getByText("Base is delayed")).toBeVisible({
				timeout: 10_000,
			});
			const paused = await browser.evaluate(
				() =>
					document
						.querySelector(".senly-checkout__amount-card-countdown")
						?.hasAttribute("data-paused") ?? false,
			);
			expect(paused).toBe(true);

			const txId = `0x${"a".repeat(64)}`;
			await browser.evaluate((hash) => {
				window.__checkoutFixture?.updateAttempt({
					stage: "detected",
					txId: hash,
					networkDelayed: false,
				});
				return null;
			}, txId);
			await expect(screen.getByRole("heading", "Transfer seen")).toBeVisible({
				timeout: 10_000,
			});

			await browser.evaluate(() => {
				window.__checkoutFixture?.updateAttempt({ stage: "confirming" });
				return null;
			});
			await expect(
				screen.getByRole("heading", "Confirming payment"),
			).toBeVisible({
				timeout: 10_000,
			});

			await browser.evaluate(() => {
				window.__checkoutFixture?.updateAttempt({ stage: "succeeded" });
				return null;
			});
			await expect(screen.getByRole("link", "View on Basescan")).toBeVisible({
				timeout: 10_000,
			});
			const explorerHref = await browser.evaluate(() => {
				const link = document.querySelector<HTMLAnchorElement>(
					"a.senly-checkout__success-link",
				);
				return link?.getAttribute("href") ?? null;
			});
			expect(explorerHref).toBe(`https://basescan.org/tx/${txId}`);
		});
	}
});

describe("Checkout responsive layout without horizontal scroll", () => {
	for (const framework of FRAMEWORKS) {
		for (const theme of THEMES) {
			test(`${framework} (${theme}): zero horizontal page scroll at 320, 390, and 1440 widths`, async ({
				app,
				browser,
				screen,
			}) => {
				await app.open(
					`/${framework}?scenario=usd&theme=${theme}&wallets=none`,
				);
				await expect(
					screen.getByRole("heading", "Choose token and network"),
				).toBeVisible();

				for (const width of WIDTHS) {
					await browser.setViewport({ width, height: 900 });
					const initial = await browser.evaluate<HorizontalMetrics>(() => ({
						scrollWidth: document.documentElement.scrollWidth,
						innerWidth: window.innerWidth,
					}));
					expect(initial.scrollWidth).toBeLessThanOrEqual(initial.innerWidth);
				}

				await browser.setViewport({ width: 1440, height: 900 });
				await browser.locator('input[type="email"]').fill("ada@example.com");
				await browser.locator('input[autocomplete="given-name"]').fill("Ada");
				await browser
					.locator('input[autocomplete="family-name"]')
					.fill("Lovelace");
				await screen.getByRole("button", "Continue").tap();
				await expect(
					screen.getByRole("heading", "Send 10.354213 USDC"),
				).toBeVisible();

				for (const width of WIDTHS) {
					await browser.setViewport({ width, height: 900 });
					const sendStep = await browser.evaluate<HorizontalMetrics>(() => ({
						scrollWidth: document.documentElement.scrollWidth,
						innerWidth: window.innerWidth,
					}));
					expect(sendStep.scrollWidth).toBeLessThanOrEqual(sendStep.innerWidth);
				}
			});
		}
	}
});
