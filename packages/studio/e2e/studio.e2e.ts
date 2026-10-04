// Prerequisite: `bun run --cwd apps/studio-fixture up && bun run --cwd apps/studio-fixture seed`.
import { readFileSync } from "node:fs";

import { test } from "@e2e-dev/web";
import { expect } from "e2e";

// The connector rotates its token every run and prints it only to stdout; the log appends across runs, so take the newest link.
const pairingFragment = (): string => {
	const log = readFileSync(".e2e/logs/studio.log", "utf8");
	const links = log.match(/#token=[A-Za-z0-9_-]{43}&port=\d+/g);
	const latest = links?.at(-1);
	if (latest === undefined)
		throw new Error("no pairing link in .e2e/logs/studio.log");
	return latest;
};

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
