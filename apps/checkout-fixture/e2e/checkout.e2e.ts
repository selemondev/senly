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
		test(`${framework}: checkout fields and payment rows share the landing page focus ring`, async ({
			app,
			browser,
			screen,
		}) => {
			for (const theme of THEMES) {
				for (const scenario of [
					"daraja-card&stablecoins",
					"paystack-methods",
				]) {
					await app.open(
						`/${framework}?scenario=${scenario}&wallets=none&preview&theme=${theme}`,
					);
					await screen.getByRole("textbox", "Email").tap();
					const fields = ["Email", "First name", "Last name", "Payment method"];
					if (scenario !== "paystack-methods") fields.push("Phone number");
					for (const field of fields) {
						if (field !== "Email") await browser.keyboard.press("Tab");
						if (field === "Payment method") {
							await expect(screen.getByRole("radio").first()).toBeFocused();
						} else {
							await expect(screen.getByRole("textbox", field)).toBeFocused();
						}
						const focus = await browser.evaluate(() => {
							const active = document.activeElement;
							if (!active) throw new Error("No focused checkout control");
							const row = active
								.closest(".senly-checkout__method-header")
								?.closest(".senly-checkout__method");
							const style = getComputedStyle(row ?? active);
							return {
								width: style.outlineWidth,
								offset: style.outlineOffset,
								line: style.outlineStyle,
								edgeMatchesRing: style.boxShadow.includes(style.outlineColor),
								extraOutline: row
									? getComputedStyle(active).outlineStyle
									: "none",
							};
						});
						expect(focus).toEqual({
							width: "2px",
							offset: "2px",
							line: "solid",
							edgeMatchesRing: true,
							extraOutline: "none",
						});
					}
				}
			}
		});
		test(`${framework}: card-only checkout never asks for mobile money or a wallet`, async ({
			app,
			browser,
			screen,
		}) => {
			await app.open(`/${framework}?scenario=card-only&wallets=none`);
			const card = screen.getByRole("radio", /Card.*Stripe/);
			await expect(card).toBeChecked();
			await expect(
				screen.getByRole("img", "Visa and Mastercard"),
			).toBeVisible();
			await screen.getByRole("img", "Visa and Mastercard").tap();
			await expect(card).toBeChecked();
			expect(
				await browser.evaluate(
					() => window.__checkoutFixture?.payKeys.length ?? null,
				),
			).toBe(0);
			await expect(browser.locator('input[autocomplete="tel"]')).toBeHidden();
			await expect(
				screen.getByText(/Mobile money|M-PESA|Stablecoins|Phone number/i),
			).toBeHidden();
			await browser.locator('input[type="email"]').fill("amina@example.test");
			await browser.locator('input[autocomplete="given-name"]').fill("Amina");
			await browser
				.locator('input[autocomplete="family-name"]')
				.fill("Wanjiru");
			await screen.getByRole("button", "Continue to Stripe").tap();
			await expect(screen.getByRole("button", "Processing")).toBeVisible();
			expect(
				await browser.evaluate(
					() =>
						document.querySelector('[role="status"]')?.textContent?.trim() ??
						null,
				),
			).toBe("We're waiting for payment confirmation.");
			await expect(screen.getByText("CARD-0042")).toBeVisible();
		});
		test(`${framework}: hovering a payment choice tints only the unselected row`, async ({
			app,
			browser,
			screen,
		}) => {
			for (const scenario of ["paystack-methods", "daraja-card&theme=dark"]) {
				await app.open(
					`/${framework}?scenario=${scenario}&wallets=none&preview`,
				);
				await expect(screen.getByRole("radio", /Card.*Paystack/)).toBeVisible();
				await browser.mouse.move(0, 0);
				for (const selected of [true, false]) {
					const selector = selected
						? ".senly-checkout__method[data-selected]"
						: ".senly-checkout__method:not([data-selected])";
					const before = await browser.evaluate((selector) => {
						const row = document.querySelector(selector)!;
						const rect = row.getBoundingClientRect();
						const style = getComputedStyle(row);
						const swatch = document.createElement("span");
						swatch.style.backgroundColor =
							"color-mix(in srgb, var(--senly-color-primary) 7%, var(--senly-checkout-panel))";
						row.append(swatch);
						const tint = getComputedStyle(swatch).backgroundColor;
						swatch.remove();
						return {
							x: rect.x + rect.width / 2,
							y: rect.y + rect.height / 2,
							fill: style.backgroundColor,
							tint,
							border: style.boxShadow,
						};
					}, selector);
					await browser.mouse.move(before.x, before.y);
					const after = await browser.evaluate(async (selector) => {
						const row = document.querySelector(selector)!;
						await Promise.all(
							row.getAnimations().map((animation) => animation.finished),
						);
						const style = getComputedStyle(row);
						return { fill: style.backgroundColor, border: style.boxShadow };
					}, selector);
					expect(after.fill).toBe(selected ? before.fill : before.tint);
					expect(after.border).toBe(selected ? before.border : "none");
				}
			}
		});
		test(`${framework}: the selected payment dot stays centered at fractional zoom`, async ({
			app,
			browser,
			screen,
		}) => {
			await app.open(`/${framework}?scenario=paystack-methods&wallets=none`);
			await expect(screen.getByRole("radio", /Card.*Paystack/)).toBeChecked();
			const offsets = await browser.evaluate(() => {
				const radio = document.querySelector(".senly-radio[data-checked]");
				const dot = radio?.querySelector(".senly-radio__indicator");
				if (!radio || !dot)
					throw new Error("Missing selected payment indicator");
				// Each edge snaps to a pixel before the browser paints the circle.
				function center(element: Element) {
					const { left, right, top, bottom } = element.getBoundingClientRect();
					return {
						x: (Math.round(left) + Math.round(right)) / 2,
						y: (Math.round(top) + Math.round(bottom)) / 2,
					};
				}
				return [1, 1.1, 1.25, 1.5, 1.75].map((zoom) => {
					document.documentElement.style.zoom = String(zoom);
					const outer = center(radio);
					const inner = center(dot);
					return Math.hypot(inner.x - outer.x, inner.y - outer.y);
				});
			});
			expect(Math.max(...offsets)).toBe(0);
		});
		test(`${framework}: Paystack shows card logos only on its card option`, async ({
			app,
			browser,
			screen,
		}) => {
			await app.open(`/${framework}?scenario=paystack-methods&wallets=none`);
			await expect(screen.getByRole("radio", /Card.*Paystack/)).toBeChecked();
			const selectedIcon = browser.locator(
				".senly-checkout__method[data-selected] [data-method-icon]",
			);
			await expect(selectedIcon).toHaveAttribute("data-method-icon", "card");
			await screen.getByText("Mobile money").tap();
			await expect(selectedIcon).toHaveAttribute("data-method-icon", "phone");
			await expect(
				screen.getByRole("radio", /Mobile money.*Paystack/),
			).toBeChecked();
			expect(
				await browser.evaluate(
					() =>
						document.activeElement?.matches(
							'input[type="radio"][tabindex="-1"], [aria-hidden="true"], [hidden]',
						) ?? false,
				),
			).toBe(false);
			await expect(
				screen.getByRole("button", "Continue to Paystack"),
			).toBeVisible();
			await expect(browser.locator('input[autocomplete="tel"]')).toBeHidden();
			await expect(
				browser.locator(
					".senly-checkout__method[data-selected] .senly-checkout__cards",
				),
			).toBeHidden();
			await screen.getByRole("img", "Visa and Mastercard").tap();
			await expect(screen.getByRole("radio", /Card.*Paystack/)).toBeChecked();
		});
		test(`${framework}: mixed checkout only asks for details of the chosen method`, async ({
			app,
			browser,
			screen,
		}) => {
			await app.open(
				`/${framework}?scenario=daraja-card&stablecoins&wallets=none&preview`,
			);
			const phone = browser.locator('input[autocomplete="tel"]');
			await expect(phone).toBeVisible();
			await screen.getByRole("radio", /Card.*Paystack/).tap();
			await expect(phone).toBeHidden();
			await expect(
				screen.getByRole("button", "Continue to Paystack"),
			).toBeVisible();
			await screen.getByText("Stablecoins (USD)").tap();
			await expect(screen.getByText("Choose token and network")).toBeVisible();
			await expect(phone).toBeHidden();
			await screen.getByText("Mobile money (KES)").tap();
			await expect(phone).toBeVisible();
			await expect(screen.getByText("Choose token and network")).toBeHidden();
		});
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

describe("Usage alert channels", () => {
	for (const framework of FRAMEWORKS) {
		test(`${framework} saves plugin IDs under their displayed names`, async ({
			app,
			browser,
			screen,
		}) => {
			await browser.setViewport({ width: 390, height: 840 });
			await app.open(
				`/usage-alerts/${framework}?preview&wallets=none&channel=telegram&channel=whatsapp&channel=%40acme/chat&channel=telegram&channel=${"x".repeat(255)}`,
			);
			const telegram = screen.getByRole("button", "Telegram");
			await expect(telegram).toHaveCount(1);
			const positions = () =>
				browser.evaluate(() =>
					Array.from(
						document.querySelectorAll(".senly-usage-alerts__channels button"),
						(button) => {
							const { left, top, right } = button.getBoundingClientRect();
							return { left, top, right };
						},
					),
				);
			const before = await positions();
			for (const { left, right } of before) {
				expect(left).toBeGreaterThanOrEqual(0);
				expect(right).toBeLessThanOrEqual(390);
			}
			await telegram.press("Space");
			await screen.getByRole("button", "WhatsApp").tap();
			await screen.getByRole("button", "Team chat").tap();
			await screen.getByRole("button", "Save").tap();
			await expect(screen.getByText("Saved")).toBeVisible();
			expect(await positions()).toEqual(before);
			const saved = await browser.evaluate(() =>
				sessionStorage.getItem("fixture-usage-alerts"),
			);
			expect(JSON.parse(saved ?? "{}").channels).toEqual([
				"email",
				"telegram",
				"whatsapp",
				"@acme/chat",
			]);
		});

		test(`${framework} keeps saved SMS editable through a failed save`, async ({
			app,
			browser,
			screen,
		}) => {
			const url = `/usage-alerts/${framework}?preview&wallets=none`;
			const sms = screen.getByRole("button", "SMS");
			const email = screen.getByRole("button", "Email");
			const save = screen.getByRole("button", "Save");
			await app.open(url);
			await expect(email).toHaveAttribute("aria-pressed", "true");
			await expect(sms).toHaveCount(0);
			await app.open(url + "&sms");
			await sms.press("Space");
			await expect(sms).toHaveAttribute("aria-pressed", "true");
			await save.tap();
			await expect(screen.getByText("Saved")).toBeVisible();
			await expect(sms).toHaveAttribute("aria-pressed", "true");

			await browser.setViewport({ width: 320, height: 740 });
			await app.open(url + "&theme=dark&saved-sms&fail-once");
			await expect(sms).toHaveAttribute("aria-pressed", "true");
			await sms.tap();
			await save.tap();
			await expect(
				screen.getByText("Could not save. Try again."),
			).toBeVisible();
			await expect(sms).toHaveAttribute("aria-pressed", "false");
			expect(
				await browser.evaluate(
					() => document.documentElement.scrollWidth <= innerWidth,
				),
			).toBe(true);
			await save.tap();
			await expect(screen.getByText("Saved")).toBeVisible();
			await expect(sms).toHaveCount(0);
			await expect(email).toHaveAttribute("aria-pressed", "true");
		});
	}
});
