// Prerequisite: `bun run --cwd apps/studio-fixture up && bun run --cwd apps/studio-fixture seed`.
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
	await expect(
		screen.getByRole("textbox", "Filter events by type"),
	).toBeVisible();
	await expect(screen.getByText("payment_intent.failed").first()).toBeVisible({
		timeout: 15_000,
	});
});
