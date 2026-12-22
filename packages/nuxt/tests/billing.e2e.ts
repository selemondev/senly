import { readFile } from "node:fs/promises";

import { test } from "@e2e-dev/web";
import { expect } from "e2e";

test("the built Nuxt app exposes billing through server routes and hosted pages", async ({
	app,
	screen,
}) => {
	const get = (path: string) => fetch(new URL(path, app.baseUrl));
	expect(await (await get("/api/status")).json()).toEqual({
		appName: "Acme",
		version: "2026-11-26",
	});
	expect((await get("/api/billing/ready")).status).toBe(200);
	expect((await get("/api/billing/customers")).status).toBe(404);
	await app.open("/checkout/expired");
	await expect(screen.getByText("Order summary")).toBeVisible();
	await app.open("/portal/expired");
	await expect(
		screen.getByText(
			"This billing portal link has expired. The merchant can send a new link.",
		),
	).toBeVisible();
});

const buyer = async (origin: string | undefined, network: "mpesa" | "usdc") => {
	if (!origin) throw new Error("Missing Nuxt app URL");
	const sandbox = await readFile(
		`.e2e/sandbox-${new URL(origin).port}`,
		"utf8",
	);
	const state = async () =>
		(await fetch(`${sandbox}/fixture/${network}`)).json();
	const { token } = await state();
	const url = `${origin}/api/billing/checkout/sessions/public/${token}`;
	return { sandbox, state, url, token };
};

const post = async (
	url: string,
	body: Record<string, string | boolean | Record<string, string>>,
	status: number,
) => {
	const response = await fetch(url, {
		method: "POST",
		body: JSON.stringify(body),
		headers: {
			"Content-Type": "application/json",
			"Idempotency-Key": crypto.randomUUID(),
			Origin: new URL(url).origin,
		},
	});
	const data = await response.json();
	expect(response.status, JSON.stringify(data)).toBe(status);
	return data;
};

test("a local M-PESA callback completes the buyer's checkout", async ({
	app,
	screen,
}) => {
	const { sandbox, state, token } = await buyer(app.baseUrl, "mpesa");
	await app.open(`/checkout/${token}`);
	await expect(screen.getByRole("heading", "Pass (KES)")).toBeVisible();
	await screen.getByRole("textbox", "Email").fill("buyer-KES@example.com");
	await screen.getByRole("textbox", "First name").fill("Amina");
	await screen.getByRole("textbox", "Last name").fill("Jones");
	await screen.getByRole("textbox", "Phone number").fill("0708000001");
	await screen.getByRole("button", "Pay").tap();
	await expect
		.poll(async () => (await fetch(`${sandbox}/sandbox/callbacks`)).json(), {
			timeout: 15_000,
		})
		.toMatchObject({
			callbacks: [{ state: "delivered", attempts: [{ status: 200 }] }],
		});
	await expect.poll(state, { timeout: 20_000 }).toMatchObject({
		status: "COMPLETE",
		payment: { status: "SUCCEEDED", currency: "KES", amount: 50_000 },
	});
});

test("a local USDC transfer completes the buyer's checkout", async ({
	app,
}) => {
	const { sandbox, state, url } = await buyer(app.baseUrl, "usdc");
	const { payment_attempt } = await post(
		`${url}/pay`,
		{
			selection: {
				type: "stablecoin",
				network: "eip155:31337",
				asset: "USDC",
				channel: "manual",
			},
		},
		202,
	);
	expect(payment_attempt).toMatchObject({
		stage: "awaiting_transfer",
		asset: "USDC",
		decimals: 6,
	});
	const transfer = await post(
		`${sandbox}/sandbox/evm/transfer`,
		{
			to: payment_attempt.address,
			amountBaseUnits: payment_attempt.amount,
			finalized: true,
		},
		200,
	);
	await post(
		`${url}/attempt/report_transaction`,
		{
			attempt_id: payment_attempt.id,
			tx_id: transfer.txHash,
		},
		202,
	);
	await expect.poll(state, { timeout: 45_000 }).toMatchObject({
		status: "COMPLETE",
		payment: { status: "SUCCEEDED", currency: "USD", amount: 775 },
	});
});
