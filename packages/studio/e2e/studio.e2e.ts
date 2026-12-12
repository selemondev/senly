import { test } from "@e2e-dev/web";
import { expect } from "e2e";

import { pairingFragment } from "./support";

test("the local UI refuses to load data without a pairing token", async ({
	app,
	screen,
}) => {
	await app.open("/");
	await expect(
		screen.getByRole("heading", "Pair with a local connector"),
	).toBeVisible();
});

test("a paired session lists seeded events", async ({ app, screen }) => {
	await app.open(`/${pairingFragment()}`);
	await screen.getByRole("link", "Events").tap();
	await expect(screen.getByRole("heading", "Events")).toBeVisible();
	const typeFilter = screen.getByRole("textbox", "Filter events by type");
	await typeFilter.fill("payment_intent.failed");
	await typeFilter.press("Enter");
	await expect(screen.getByText("payment_intent.failed").first()).toBeVisible({
		timeout: 15_000,
	});
});

test("the SQL console rejects billing writes without offering confirmation", async ({
	app,
	screen,
}) => {
	const sql = encodeURIComponent(
		"UPDATE payment_intents SET amount = 1 WHERE false",
	);
	await app.open(`/database/console?sql=${sql}${pairingFragment()}`);
	await expect(screen.getByText("payment_intents").first()).toBeVisible();
	await screen.getByRole("button", "Run").tap();
	await expect(
		screen.getByRole("heading", "The SQL console is read-only"),
	).toBeVisible();
	await expect(
		screen.getByText("Use a Studio billing action", { exact: false }),
	).toBeVisible();
});
