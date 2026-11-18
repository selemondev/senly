import { test } from "@e2e-dev/web";
import { expect } from "e2e";

test("every landing chapter renders", async ({ app, screen }) => {
	await app.open("/");
	for (const title of [
		"Charge five ways with one SDK",
		"No payment lost. None counted twice.",
		"Keep your revenue, your data and your code",
		"Customers, webhooks and SQL",
		"Works with the stack you already chose",
		"Extend Senly in one line",
		"Keep your email provider",
		"Set up billing in one command",
	]) {
		await expect(screen.getByRole("heading", title)).toBeAttached();
	}
});

test("the Studio list opens the row a visitor picks", async ({
	app,
	agent,
	screen,
}) => {
	await app.open("/");
	await agent.act("in the Studio section, open the Webhooks row");
	await expect(screen.getByRole("button", "Webhooks")).toHaveAttribute(
		"aria-expanded",
		"true",
	);
});
