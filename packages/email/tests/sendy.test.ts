import { createHmac } from "node:crypto";

import { describe, expect, it } from "vitest";

import { sendyAdapter } from "../src/sendy-adapter/index.js";

const options = {
	apiKey: "snd_key_test",
	from: "Billing <billing@example.test>",
};
const message = {
	to: "customer@example.test",
	subject: "INV-007",
	html: "<p>Invoice</p>",
	text: "Invoice",
};

const queued = () =>
	Response.json(
		{
			data: {
				type: "emails",
				id: "123",
				attributes: { status: "queued", message_id: null },
			},
		},
		{ status: 202 },
	);

describe("Sendy email", () => {
	it("submits one JSON:API email and returns the queued job ID", async () => {
		const requests: Request[] = [];
		const adapter = sendyAdapter({
			...options,
			fetchImpl: async (url, init) => {
				requests.push(new Request(url, init));
				return queued();
			},
		});
		expect(
			await adapter.send({ ...message, idempotencyKey: "invoice-7" }),
		).toEqual({
			id: "123",
			provider: "sendy",
			accepted: ["customer@example.test"],
		});
		const [request] = requests;
		if (!request) throw new Error("Missing Sendy request");
		expect(request.url).toBe("https://usesendy.com/api/v1/emails");
		expect(request.method).toBe("POST");
		expect(request.redirect).toBe("error");
		expect(request.headers.get("authorization")).toBe("Bearer snd_key_test");
		expect(request.headers.get("idempotency-key")).toBe("invoice-7");
		expect(request.headers.get("content-type")).toBe(
			"application/vnd.api+json",
		);
		expect(request.headers.get("accept")).toBe("application/vnd.api+json");
		expect(await request.json()).toEqual({
			data: { type: "emails", attributes: { from: options.from, ...message } },
		});
	});

	it("gives separate sends of identical content distinct keys by default", async () => {
		const keys: string[] = [];
		const adapter = sendyAdapter({
			...options,
			fetchImpl: async (_, init) => {
				keys.push(new Headers(init.headers).get("Idempotency-Key") ?? "");
				return queued();
			},
		});
		await adapter.send(message);
		await adapter.send(message);
		expect(new Set(keys).size).toBe(2);
		expect(keys).not.toContain("");
	});

	it("keeps status lookups isolated and distinguishes acceptance from a bounce", async () => {
		const requests: Request[] = [];
		const adapter = sendyAdapter({
			...options,
			fetchImpl: async (url, init) => {
				requests.push(new Request(url, init));
				return Response.json({
					data: {
						type: "emails",
						id: "123",
						attributes: {
							status: "accepted",
							message_id: "provider-id",
							delivery_status: "bounced",
							delivery_at: 1780000000,
							delivery_detail: "Mailbox unavailable",
						},
					},
				});
			},
		});
		expect(await adapter.getDelivery("123")).toEqual({
			id: "123",
			status: "accepted",
			deliveryStatus: "bounced",
			deliveryAt: 1780000000,
			detail: "Mailbox unavailable",
		});
		expect(requests[0]?.method).toBe("GET");
		expect(requests[0]?.url).toBe("https://usesendy.com/api/v1/emails/123");
		expect(requests[0]?.headers.get("authorization")).toBe(
			"Bearer snd_key_test",
		);
		await expect(adapter.getDelivery("444")).rejects.toThrow(
			"invalid email job",
		);
		await expect(adapter.getDelivery("../")).rejects.toThrow("job ID");
		expect(requests.length).toBe(2);
		expect(adapter.deliveryScope).not.toBe(
			sendyAdapter({ ...options, apiKey: "other" }).deliveryScope,
		);
	});

	it("accepts the documented byte limits and refuses unsupported messages before sending", async () => {
		let count = 0;
		const adapter = sendyAdapter({
			...options,
			fetchImpl: async () => {
				count++;
				return queued();
			},
		});
		await adapter.send({
			...message,
			subject: "a".repeat(255),
			text: "é".repeat(30_000),
			html: "b".repeat(60_000),
			idempotencyKey: "i".repeat(128),
		});
		for (const change of [
			{ subject: "é".repeat(128) },
			{ subject: "test\r\nCc: recipient@example.test" },
			{ to: ["a@example.test", "b@example.test"] },
			{ to: "Customer <a@example.test>" },
			{ cc: ["cc@example.test"] },
			{ bcc: ["bcc@example.test"] },
			{ replyTo: "reply@example.test" },
			{ text: "é".repeat(30_001) },
			{ html: "b".repeat(60_001) },
			{ text: "\u0000".repeat(50_000) },
			{ idempotencyKey: "" },
			{ idempotencyKey: "i".repeat(129) },
		])
			await expect(
				adapter.send({ ...message, ...change }),
			).rejects.toMatchObject({ retryable: false, deliveryUnknown: false });
		expect(count).toBe(1);
	});

	it("handles credit shortages, conflicts and temporary request failures without logging the body", async () => {
		for (const [status, reason, retryable, deliveryUnknown] of [
			[402, "credits", false, false],
			[409, "delivery delay", false, false],
			[429, "rate limited", true, false],
			[500, "could not complete", true, true],
		] as const) {
			const adapter = sendyAdapter({
				...options,
				fetchImpl: async () =>
					Response.json(
						{
							errors: [
								{ detail: "recipient_delivery_delayed customer@example.test" },
							],
						},
						{ status },
					),
			});
			const error = await adapter.send(message).catch((e: Error) => e);
			expect(error).toMatchObject({
				provider: "sendy",
				retryable,
				deliveryUnknown,
			});
			expect(String(error)).toContain(reason);
			expect(String(error)).not.toContain("customer@example.test");
		}
	});

	it("does not restart a failed job or retry a key that belongs to another email", async () => {
		for (const fetchImpl of [
			async () =>
				Response.json({
					data: { type: "emails", id: "123", attributes: { status: "failed" } },
				}),
			async () =>
				Response.json(
					{
						errors: [
							{
								detail:
									"Idempotency-Key was already used for a different email",
							},
						],
					},
					{ status: 409 },
				),
		])
			await expect(
				sendyAdapter({ ...options, fetchImpl }).send(message),
			).rejects.toMatchObject({ retryable: false, deliveryUnknown: false });
	});

	it("reports an unknown outcome when the job acknowledgement is lost or invalid", async () => {
		for (const fetchImpl of [
			async () => {
				throw new Error("Socket closed");
			},
			async () =>
				new Response(
					new ReadableStream({
						start(controller) {
							controller.error(new DOMException("Timeout", "TimeoutError"));
						},
					}),
					{ status: 202 },
				),
			async () =>
				Response.json({
					data: {
						type: "emails",
						id: "123",
						attributes: { status: "invalid" },
					},
				}),
			async () =>
				Response.json({
					data: { type: "emails", attributes: { status: "queued" } },
				}),
		])
			await expect(
				sendyAdapter({ ...options, fetchImpl }).send(message),
			).rejects.toMatchObject({ retryable: true, deliveryUnknown: true });
	});
});

describe("Sendy delivery webhooks", () => {
	const webhookSecret = "test-signing-secret";
	const event = {
		data: {
			type: "webhook-events",
			id: "evt_example",
			attributes: {
				event: "email.bounced",
				occurred_at: "2026-11-26T08:00:00Z",
				failure: { code: "mailbox_not_found", retryable: false },
				recipient: { type: "email", address: "customer@example.test" },
			},
			relationships: { message: { data: { type: "emails", id: "12345" } } },
		},
	};
	const body = new TextEncoder().encode(JSON.stringify(event, null, 2));
	const signed = (bytes: Uint8Array, skew = 0) => {
		const timestamp = String(Math.floor(Date.now() / 1000) + skew);
		const signature = createHmac("sha256", webhookSecret)
			.update(timestamp + ".")
			.update(bytes)
			.digest("hex");
		return new Headers({
			"Content-Type": "application/vnd.api+json; charset=utf-8",
			"Sendy-Webhook-Timestamp": timestamp,
			"Sendy-Webhook-Signature": "v1=" + signature,
		});
	};

	it("relates the signed event to the original job without copying the recipient", () => {
		const adapter = sendyAdapter({ ...options, webhookSecret });
		expect(adapter.verifyWebhook?.(body, signed(body))).toEqual({
			eventId: "evt_example",
			id: "12345",
			deliveryStatus: "bounced",
			occurredAt: Date.UTC(2026, 10, 26, 8) / 1000,
			failureCode: "mailbox_not_found",
		});
	});

	it("refuses changed bytes, invalid payloads, duplicate signatures and timestamps outside the replay window", () => {
		const adapter = sendyAdapter({ ...options, webhookSecret });
		const headers = signed(body);
		const wrongType = signed(body);
		wrongType.set("Content-Type", "application/json");
		expect(adapter.verifyWebhook?.(body, wrongType)).toBeNull();
		const compact = new TextEncoder().encode(JSON.stringify(event));
		expect(adapter.verifyWebhook?.(compact, headers)).toBeNull();
		headers.append("Sendy-Webhook-Signature", "v1=bad");
		expect(adapter.verifyWebhook?.(body, headers)).toBeNull();
		for (const skew of [-400, 400])
			expect(adapter.verifyWebhook?.(body, signed(body, skew))).toBeNull();
		for (const malformed of [
			"{",
			"{}",
			JSON.stringify(event).replace("email.bounced", "email.opened"),
		]) {
			const bytes = new TextEncoder().encode(malformed);
			expect(adapter.verifyWebhook?.(bytes, signed(bytes))).toBeNull();
		}
	});
});
