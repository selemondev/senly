import { describe, test } from "@e2e-dev/web";
import { expect } from "e2e";

const FRAMEWORKS = ["react", "vue", "svelte"] as const;
const LOCAL_CHAIN_ID = 31337;

type Seeded = { token: string; amount_total: number };
type AttemptRow = {
	status: string;
	network: string;
	currency: string;
	amount: string;
};

describe("Checkout wallet path against a real Senly server on anvil", () => {
	for (const framework of FRAMEWORKS) {
		test(`${framework}: pays a seeded USD 10.35 invoice from an EIP-6963 wallet and the watcher settles it as SUCCEEDED`, async ({
			app,
			browser,
			screen,
		}) => {
			const seeded: Seeded = await (
				await fetch(new URL("/e2e/seed", app.baseUrl), { method: "POST" })
			).json();
			expect(seeded.amount_total).toBe(1035);
			const attempts = async (): Promise<AttemptRow[]> =>
				(
					await fetch(
						new URL(`/e2e/attempts?token=${seeded.token}`, app.baseUrl),
					)
				).json();
			expect(await attempts()).toEqual([]);

			await app.open(
				`/${framework}?apiURL=/api/billing&token=${seeded.token}&injected=1&chain=${LOCAL_CHAIN_ID}`,
			);
			await expect(
				screen.getByRole("heading", "Choose token and network"),
			).toBeVisible();
			await expect(screen.getByText("Local EVM")).toBeVisible();
			await browser.locator('input[type="email"]').fill("ada@example.com");
			await browser.locator('input[autocomplete="given-name"]').fill("Ada");
			await browser
				.locator('input[autocomplete="family-name"]')
				.fill("Lovelace");
			await screen.getByRole("button", "Continue").tap();
			await expect(
				browser.locator(".senly-checkout__stablecoin-title"),
			).toContainText(/^Pay 10\.35\d{4} USDC$/);

			await screen.getByRole("button", "Connect wallet").tap();
			await screen.getByRole("button", "MetaMask, installed").tap();
			await expect(screen.getByRole("heading", "Review and pay")).toBeVisible();
			await browser.locator(".senly-checkout__stablecoin-primary").tap();

			await expect(
				screen.getByRole("heading", "Payment successful"),
			).toBeVisible({ timeout: 90_000 });
			await expect(browser.locator(".senly-checkout__success")).toContainText(
				"USDC on Local EVM",
			);

			const settled = await attempts();
			expect(settled).toEqual([
				{
					status: "SUCCEEDED",
					network: "eip155:31337",
					currency: "USD",
					amount: "1035",
				},
			]);

			const view: { payment_attempt: { tx_id: string | null } } = await (
				await fetch(
					new URL(
						`/api/billing/checkout/sessions/public/${seeded.token}/attempt`,
						app.baseUrl,
					),
				)
			).json();
			expect(view.payment_attempt.tx_id).toMatch(/^0x[0-9a-f]{64}$/);
		});
	}
});
