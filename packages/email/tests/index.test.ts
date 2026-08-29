import { describe, expect, it, vi } from "vitest";
import type { EmailMessage } from "../src/index.js";
import { defineEmailAdapter } from "../src/index.js";

describe("defineEmailAdapter", () => {
	it("returns the declared adapter and preserves its send result", async () => {
		const send = vi.fn(async (_message: Readonly<EmailMessage>) => ({
			id: "message_123",
		}));
		const adapter = { send };
		const defined = defineEmailAdapter(adapter);
		const message = {
			from: { email: "billing@example.test", name: "Billing" },
			html: "<p>Your receipt is ready.</p>",
			subject: "Your receipt",
			text: "Your receipt is ready.",
			to: [{ email: "customer@example.test" }],
		} as const;

		await expect(defined.send(message)).resolves.toEqual({
			id: "message_123",
		});
		expect(defined).toBe(adapter);
		expect(send).toHaveBeenCalledWith(message);
	});
});
