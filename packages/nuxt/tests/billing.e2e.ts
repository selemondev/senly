import { readFile } from "node:fs/promises";

import { test } from "@e2e-dev/web";
import { expect } from "e2e";

import type { CallbackRecord, PromptView } from "../../sandbox/src";

test("the built Nuxt app exposes billing through server routes and hosted pages", async ({
	app,
	screen,
}) => {
	const get = (path: string) => fetch(new URL(path, app.baseUrl));
	expect(await (await get("/api/status")).json()).toEqual({
		appName: "Acme",
		version: "2026-12-27",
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

const sandboxFor = async (origin: string | undefined) => {
	if (!origin) throw new Error("Missing Nuxt app URL");
	return readFile(`.e2e/sandbox-${new URL(origin).port}`, "utf8");
};

const callbacksFor = async (sandbox: string): Promise<CallbackRecord[]> =>
	(await (await fetch(`${sandbox}/sandbox/callbacks`)).json()).callbacks;

const buyer = async (origin: string | undefined, network: "mpesa" | "usdc") => {
	const sandbox = await sandboxFor(origin);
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
		.poll(() => callbacksFor(sandbox), {
			timeout: 15_000,
		})
		.toEqual(
			expect.arrayContaining([
				expect.objectContaining({
					body: {
						Body: {
							stkCallback: expect.objectContaining({
								CallbackMetadata: {
									Item: expect.arrayContaining([
										{ Name: "Amount", Value: 500 },
									]),
								},
							}),
						},
					},
					state: "delivered",
					attempts: [expect.objectContaining({ status: 200 })],
				}),
			]),
		);
	await expect.poll(state, { timeout: 20_000 }).toMatchObject({
		status: "COMPLETE",
		payment: { status: "SUCCEEDED", currency: "KES", amount: 50_000 },
	});
});

test("a customer changes the default number, cancels, resumes and pays in the hosted portal", async ({
	app,
	browser,
	screen,
}) => {
	const sandbox = await sandboxFor(app.baseUrl);
	const { path } = await post(`${sandbox}/fixture/portal`, {}, 200);
	await app.open(path);
	const button = (name: string | RegExp) => screen.getByRole("button", name);
	await button("Payment methods").tap();
	const methods = screen.getByRole("region", "M-Pesa");
	await expect(methods).toContainText(/0012\s*Default/);
	await button("Make default").tap();
	await expect(methods).toContainText(/0001\s*Default/);

	await button("Overview").tap();
	await button("Cancel plan").longPress({ duration: 1500 });
	await expect(button("Undo")).toBeVisible();
	await button("Resume plan").tap({ timeout: 10_000 });
	await expect(button("Cancel plan")).toBeVisible();
	await browser.reload();
	await expect(button("Cancel plan")).toBeVisible();
	await button(/^Pay now, invoice /).tap();
	await expect(screen.getByRole("radio", /M-PESA.*0001/)).toBeChecked();
	await button("Pay").tap();
	await expect(screen.getByRole("heading", "Payment successful")).toBeVisible({
		timeout: 20_000,
	});
	await button("Continue").tap();
	await expect(screen.getByRole("cell", "Paid")).toBeVisible();
	await expect(button(/^Pay now, invoice /)).toBeHidden();
});

test("the portal saves a number once after a dropped M-PESA callback is redelivered", async ({
	app,
	browser,
	screen,
}) => {
	const sandbox = await sandboxFor(app.baseUrl);
	const { path } = await post(`${sandbox}/fixture/portal`, {}, 200);
	const previous = new Set((await callbacksFor(sandbox)).map((c) => c.id));
	await app.open(path);
	const methods = screen.getByRole("button", "Payment methods");
	await methods.tap();
	await screen.getByRole("button", "Add phone number").tap();
	await screen.getByRole("textbox", "Phone number").fill("0708000011");
	await screen.getByRole("button", "Send prompt").tap();
	await expect(screen.getByRole("status")).toContainText(
		"Approve the KES 1.00",
	);
	const saved = screen.getByRole("region", "M-Pesa");
	const dropped = async () =>
		(await callbacksFor(sandbox)).filter(
			(c) => c.state === "dropped" && !previous.has(c.id),
		);
	await expect.poll(dropped, { timeout: 15_000 }).toHaveLength(1);
	const [callback] = await dropped();
	if (
		!callback ||
		!app.baseUrl ||
		new URL(callback.url).origin !== new URL(app.baseUrl).origin
	)
		throw new Error("Expected a local M-PESA callback.");
	const prompt: PromptView = await (
		await fetch(`${sandbox}/sandbox/prompts/${callback.checkoutRequestId}`)
	).json();
	expect(prompt).toMatchObject({
		scenario: "lost_callback",
		status: "completed",
		amount: { currency: "KES", minorUnits: 100 },
	});
	await expect(saved).toContainText(/0012\s*Default/);
	for (let delivery = 0; delivery < 2; delivery++) {
		const response = await fetch(callback.url, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify(callback.body),
			redirect: "error",
		});
		expect(response.status).toBe(200);
	}
	await expect(saved).toContainText(/0011\s*Default/, { timeout: 55_000 });
	await browser.reload();
	await methods.tap();
	await expect(saved).toContainText(/0011\s*Default/);
	await expect(
		screen.getByRole("listitem").filter({ hasText: "0011" }),
	).toHaveCount(1);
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
