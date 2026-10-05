import { test } from "@e2e-dev/web";
import { expect } from "e2e";

test("every landing chapter renders", async ({ app, screen }) => {
	await app.open("/");
	for (const title of [
		"Charge any way you like",
		"Everything around billing, already built",
		"Your billing, at a glance.",
		"Works with your favourite frameworks",
		"Extend Senly in one line",
		"Send with the provider you already use",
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
