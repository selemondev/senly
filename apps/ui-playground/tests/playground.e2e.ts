import { beforeEach, test } from "@e2e-dev/web";
import { expect } from "e2e";

test("theme mode switches between the split view and a single pane", async ({
	app,
	screen,
}) => {
	await app.open("/");
	await expect(screen.getByRole("button", "A/B split")).toHaveAttribute(
		"aria-pressed",
		"true",
	);
	await expect(screen.getByRole("heading", "Dialog")).toHaveCount(2);

	await screen.getByRole("button", "Dark").tap();
	await expect(screen.getByRole("button", "Dark")).toHaveAttribute(
		"aria-pressed",
		"true",
	);
	await expect(screen.getByRole("heading", "Dialog")).toHaveCount(1);
});

test.describe("light pane", () => {
	beforeEach(async ({ app, screen }) => {
		await app.open("/");
		await screen.getByRole("button", "Light").tap();
		await expect(screen.getByRole("heading", "Dialog")).toHaveCount(1);
	});

	test.skip("Edit profile dialog closes on Escape and returns focus to its trigger", async ({
		screen,
		browser,
	}) => {
		await screen.getByRole("button", "Edit profile").tap();
		const dialog = screen.getByRole("dialog");
		await expect(dialog).toBeVisible();
		await expect(dialog.getByRole("button", "Close")).toBeVisible();
		await browser.keyboard.press("Escape");
		await expect(dialog).toBeHidden();
		await expect(screen.getByRole("button", "Edit profile")).toBeFocused();
	});

	test("combobox shows the empty state for an unknown fruit", async ({
		screen,
	}) => {
		const input = screen.getByPlaceholder("Search fruit…");
		await input.pressSequentially("zzz");
		await expect(screen.getByText("No fruit found.")).toBeVisible();
	});

	test("fields use the checkout focus ring and keep the error color", async ({
		browser,
		screen,
	}) => {
		for (const placeholder of [
			"you@example.com",
			"Leave a note…",
			"Invalid input",
		]) {
			await screen.getByPlaceholder(placeholder).first().tap();
			const ring = await browser.evaluate(() => {
				const field = document.activeElement;
				if (!field) throw new Error("Expected a focused field");
				const style = getComputedStyle(field);
				const token =
					field.getAttribute("aria-invalid") === "true"
						? "--senly-color-destructive"
						: "--senly-color-ring";
				const sample = document.createElement("span");
				sample.style.color = style.getPropertyValue(token);
				document.body.append(sample);
				const expectedColor = getComputedStyle(sample).color;
				sample.remove();
				return {
					width: style.outlineWidth,
					offset: style.outlineOffset,
					matchesBorder: style.outlineColor === style.borderTopColor,
					matchesToken: style.outlineColor === expectedColor,
				};
			});
			expect(ring).toEqual({
				width: "2px",
				offset: "2px",
				matchesBorder: true,
				matchesToken: true,
			});
		}
	});

	test("accordion keeps a single item open", async ({ screen }) => {
		await expect(screen.getByRole("button", "Shipping")).toHaveAttribute(
			"aria-expanded",
			"true",
		);
		await screen.getByRole("button", "Returns").tap();
		await expect(screen.getByRole("button", "Returns")).toHaveAttribute(
			"aria-expanded",
			"true",
		);
		await expect(screen.getByRole("button", "Shipping")).toHaveAttribute(
			"aria-expanded",
			"false",
		);
	});

	test.skip("toast appears and can be dismissed", async ({ screen }) => {
		await screen.getByRole("button", "Show toast").tap();
		await expect(
			screen.getByText("Your changes have been saved."),
		).toBeVisible();
		await screen.getByRole("button", "Close").tap();
		await expect(
			screen.getByText("Your changes have been saved."),
		).toBeHidden();
	});
});
