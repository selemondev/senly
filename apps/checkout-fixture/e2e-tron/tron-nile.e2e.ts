import { type Browser, describe, test } from "@e2e-dev/web";
import { expect, type Screen } from "e2e";
import jsQR from "jsqr";

const FRAMEWORKS = ["react", "vue", "svelte"] as const;
const NILE_CHAIN = "tron:3448148188";
const NILE_USDT = "TXYZopYRdj2D9XRtbG411XZZ3kM5VkAeBf";
const TRON_ADDRESS = /^T[1-9A-HJ-NP-Za-km-z]{33}$/;
const SETTLED = [
	{ status: "SUCCEEDED", network: NILE_CHAIN, currency: "USD", amount: "1035" },
];

type Seeded = { token: string; amount_total: number };
type AttemptRow = {
	status: string;
	network: string;
	currency: string;
	amount: string;
};
type Raster = { size: number; dark: string };
const OPEN_ATTEMPT = /^(STARTED|PENDING)$/;

type SeededCheckout = {
	token: string;
	attempts(): Promise<AttemptRow[]>;
};

async function seed(baseUrl: string): Promise<SeededCheckout> {
	const seeded: Seeded = await (
		await fetch(new URL("/e2e/seed", baseUrl), { method: "POST" })
	).json();
	expect(seeded.amount_total).toBe(1035);
	const attempts = async (): Promise<AttemptRow[]> =>
		(
			await fetch(new URL(`/e2e/attempts?token=${seeded.token}`, baseUrl))
		).json();
	expect(await attempts()).toEqual([]);
	return { token: seeded.token, attempts };
}

async function fillContact(browser: Browser) {
	await browser.locator('input[type="email"]').fill("ada@example.com");
	await browser.locator('input[autocomplete="given-name"]').fill("Ada");
	await browser.locator('input[autocomplete="family-name"]').fill("Lovelace");
}

/** Draws the QR the page shows onto a canvas with its computed colours and decodes it, as a phone camera would. */
async function scanQr(browser: Browser, label: string): Promise<string | null> {
	const raster = await browser.evaluate(async (name: string) => {
		const svg = document.querySelector(`svg[role="img"][aria-label="${name}"]`);
		if (svg === null) return null;
		const copy = svg.cloneNode(true);
		if (!(copy instanceof Element)) return null;
		const painted = [svg, ...svg.querySelectorAll("*")];
		const targets = [copy, ...copy.querySelectorAll("*")];
		painted.forEach((element, index) => {
			const style = getComputedStyle(element);
			targets[index]?.setAttribute("fill", style.fill);
			targets[index]?.setAttribute("stroke", style.stroke);
			targets[index]?.setAttribute("opacity", style.opacity);
		});
		const size = 480;
		copy.setAttribute("width", String(size));
		copy.setAttribute("height", String(size));
		const image = new Image();
		image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(new XMLSerializer().serializeToString(copy))}`;
		await image.decode();
		const canvas = document.createElement("canvas");
		canvas.width = size;
		canvas.height = size;
		const context = canvas.getContext("2d");
		if (context === null) return null;
		context.fillStyle = "#fff";
		context.fillRect(0, 0, size, size);
		context.drawImage(image, 0, 0, size, size);
		const { data } = context.getImageData(0, 0, size, size);
		let dark = "";
		for (let index = 0; index < data.length; index += 4)
			dark +=
				data[index]! + data[index + 1]! + data[index + 2]! < 384 ? "1" : "0";
		return { size, dark } satisfies Raster;
	}, label);
	if (raster === null) return null;
	const pixels = new Uint8ClampedArray(raster.size * raster.size * 4);
	for (let index = 0; index < raster.dark.length; index += 1) {
		const shade = raster.dark[index] === "1" ? 0 : 255;
		pixels.set([shade, shade, shade, 255], index * 4);
	}
	return jsQR(pixels, raster.size, raster.size)?.data ?? null;
}

function baseUnits(shown: string, decimals: number): string {
	const [whole = "", fraction = ""] = shown.split(".");
	return BigInt(`${whole}${fraction.padEnd(decimals, "0")}`).toString();
}

describe("Checkout wallet path against a real Senly server on Tron Nile", () => {
	for (const framework of FRAMEWORKS) {
		test(
			`${framework}: pays a seeded USD 10.35 invoice in Nile USDT from TronLink and the watcher settles it as SUCCEEDED`,
			{ timeout: 300_000 },
			async ({ app, browser, screen }) => {
				const { token, attempts } = await seed(app.baseUrl);

				await app.open(
					`/${framework}?apiURL=/api/billing&token=${token}&tron=nile`,
				);
				await expect(
					screen.getByRole("heading", "Choose token and network"),
				).toBeVisible();
				await expect(screen.getByText("Tron Nile")).toBeVisible();
				await fillContact(browser);
				await screen.getByRole("button", "Continue").tap();
				await expect(
					browser.locator(".senly-checkout__stablecoin-title"),
				).toContainText(/^Pay 10\.35\d{4} USDT$/);

				await screen.getByRole("button", "Connect wallet").tap();
				await screen.getByRole("button", "TronLink, installed").tap();
				await expect(
					screen.getByRole("heading", "Review and pay"),
				).toBeVisible();
				await browser.locator(".senly-checkout__stablecoin-primary").tap();

				await expect(
					screen.getByRole("heading", "Payment successful"),
				).toBeVisible({ timeout: 240_000 });
				await expect(browser.locator(".senly-checkout__success")).toContainText(
					"USDT on Tron Nile",
				);
				expect(
					await browser.evaluate(
						() =>
							document
								.querySelector("a.senly-checkout__success-link")
								?.getAttribute("href") ?? null,
					),
				).toMatch(
					/^https:\/\/nile\.tronscan\.org\/#\/transaction\/[0-9a-f]{64}$/,
				);
				expect(await attempts()).toEqual(SETTLED);
			},
		);
	}
});

type Checkout = SeededCheckout & { address: string; amount: string };

async function readSendStep(browser: Browser) {
	const shown = await browser.evaluate(() => ({
		amount:
			document.querySelector(".senly-checkout__amount-card-value")
				?.textContent ?? "",
		addresses: [
			...document.querySelectorAll(
				".senly-checkout__address:not([data-short])",
			),
		].map((element) => element.textContent ?? ""),
	}));
	const amount = /^(\d+\.\d{6}) USDT$/.exec(shown.amount.trim())?.[1];
	const [address, ...others] = new Set(shown.addresses);
	if (amount === undefined || address === undefined)
		throw new Error(
			`The send step shows amount "${shown.amount}" and addresses ${JSON.stringify(shown.addresses)}.`,
		);
	expect(others).toEqual([]);
	expect(address).toMatch(TRON_ADDRESS);
	return { address, amount };
}

async function openWithoutWallet(
	app: { baseUrl: string; open(path: string): Promise<void> },
	browser: Browser,
	screen: Screen,
	framework: string,
): Promise<Checkout> {
	const seeded = await seed(app.baseUrl);
	await app.open(
		`/${framework}?apiURL=/api/billing&token=${seeded.token}&wallets=none`,
	);
	await expect(screen.getByText("Tron Nile")).toBeVisible();
	await fillContact(browser);
	await screen.getByRole("button", "Continue").tap();
	await expect(
		screen.getByRole("heading", /^Send 10\.35\d{4} USDT$/),
	).toBeVisible();
	expect(await browser.locator(".senly-checkout__wallet-row").count()).toBe(0);
	return { ...seeded, ...(await readSendStep(browser)) };
}

async function sendFromPayer(
	baseUrl: string,
	to: string,
	amount: string,
): Promise<string> {
	const sent: { txid: string } = await (
		await fetch(new URL("/e2e/tron/send", baseUrl), {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ contract: NILE_USDT, to, amount }),
		})
	).json();
	expect(sent.txid).toMatch(/^[0-9a-f]{64}$/);
	return sent.txid;
}

async function receiptStatus(baseUrl: string, txid: string) {
	const receipt: { status: string } | null = await (
		await fetch(new URL(`/e2e/receipt?txid=${txid}`, baseUrl))
	).json();
	return receipt?.status ?? null;
}

async function applyAsMerchant(baseUrl: string, token: string, txid: string) {
	const response = await fetch(
		new URL(`/e2e/apply?token=${token}&txid=${txid}`, baseUrl),
		{ method: "POST" },
	);
	if (!response.ok)
		throw new Error(
			`Applying ${txid} answered ${response.status}: ${await response.text()}`,
		);
}

describe("Checkout address and QR path against a real Senly server on Tron Nile", () => {
	for (const framework of FRAMEWORKS) {
		test(
			`${framework}: the QR decodes to the shown address, and sending the shown amount there from another wallet settles the USD 10.35 invoice as SUCCEEDED`,
			{ timeout: 300_000 },
			async ({ app, browser, screen }) => {
				const checkout = await openWithoutWallet(
					app,
					browser,
					screen,
					framework,
				);
				expect(await scanQr(browser, "QR code for the Tron Nile address")).toBe(
					checkout.address,
				);

				const txid = await sendFromPayer(
					app.baseUrl,
					checkout.address,
					baseUnits(checkout.amount, 6),
				);
				await expect(
					screen.getByRole("heading", "Payment successful"),
				).toBeVisible({ timeout: 240_000 });
				await expect(
					browser.locator("a.senly-checkout__success-link"),
				).toHaveAttribute(
					"href",
					`https://nile.tronscan.org/#/transaction/${txid}`,
				);
				expect(await checkout.attempts()).toEqual(SETTLED);
			},
		);
	}
});

describe("Checkout on Tron Nile when the buyer sends a different amount or pays late", () => {
	test(
		"react: 5 USDT to a 10.35 USDT payment waits for the merchant, who applies it; the buyer then sends the rest checkout shows and the payment settles",
		{ timeout: 900_000 },
		async ({ app, browser, screen }) => {
			const checkout = await openWithoutWallet(app, browser, screen, "react");
			const part = await sendFromPayer(
				app.baseUrl,
				checkout.address,
				"5000000",
			);
			await expect
				.poll(() => receiptStatus(app.baseUrl, part), { timeout: 300_000 })
				.toBe("UNMATCHED");
			await expect(
				screen.getByRole("heading", `Send ${checkout.amount} USDT`),
			).toBeVisible();
			expect((await checkout.attempts()).map((row) => row.status)).toEqual([
				expect.stringMatching(OPEN_ATTEMPT),
			]);

			await applyAsMerchant(app.baseUrl, checkout.token, part);
			await expect(screen.getByText(/ USDT left to send\.$/)).toBeVisible({
				timeout: 60_000,
			});
			const rest = await readSendStep(browser);
			expect(rest.address).toBe(checkout.address);
			await sendFromPayer(
				app.baseUrl,
				checkout.address,
				baseUnits(rest.amount, 6),
			);

			await expect(
				screen.getByRole("heading", "Payment successful"),
			).toBeVisible({ timeout: 300_000 });
			expect(await checkout.attempts()).toEqual(SETTLED);
		},
	);

	test(
		"react: 12 USDT to a 10.35 USDT payment waits for the merchant, who applies it; the payment settles and Senly refunds the extra USD 1.65",
		{ timeout: 600_000 },
		async ({ app, browser, screen }) => {
			const checkout = await openWithoutWallet(app, browser, screen, "react");
			const sent = await sendFromPayer(
				app.baseUrl,
				checkout.address,
				"12000000",
			);
			await expect
				.poll(() => receiptStatus(app.baseUrl, sent), { timeout: 300_000 })
				.toBe("UNMATCHED");
			expect((await checkout.attempts()).map((row) => row.status)).toEqual([
				expect.stringMatching(OPEN_ATTEMPT),
			]);

			await applyAsMerchant(app.baseUrl, checkout.token, sent);
			await expect(
				screen.getByRole("heading", "Payment successful"),
			).toBeVisible({ timeout: 120_000 });
			expect(await checkout.attempts()).toEqual(SETTLED);
			const refunds: { currency: string; amount: string }[] = await (
				await fetch(
					new URL(`/e2e/refunds?token=${checkout.token}`, app.baseUrl),
				)
			).json();
			expect(refunds).toEqual([
				expect.objectContaining({ currency: "USD", amount: "165" }),
			]);
		},
	);

	test(
		"react: the exact amount sent after the reserved window closes still settles the payment as SUCCEEDED",
		{ timeout: 900_000 },
		async ({ app, browser, screen }) => {
			const checkout = await openWithoutWallet(app, browser, screen, "react");
			await expect(
				screen.getByRole("heading", "Amount no longer reserved"),
			).toBeVisible({ timeout: 420_000 });

			await sendFromPayer(
				app.baseUrl,
				checkout.address,
				baseUnits(checkout.amount, 6),
			);
			await expect
				.poll(
					async () => (await checkout.attempts()).map((row) => row.status),
					{
						timeout: 300_000,
					},
				)
				.toEqual(["SUCCEEDED"]);
			await expect(
				screen.getByRole("heading", "Payment successful"),
			).toBeVisible({ timeout: 60_000 });
		},
	);
});
