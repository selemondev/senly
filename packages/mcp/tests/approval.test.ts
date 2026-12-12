import { expect, it } from "bun:test";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { ElicitRequestSchema } from "@modelcontextprotocol/sdk/types.js";

import { createGuardedRequester } from "../src/server/guarded-request";
import { createSenlyMcpRuntime } from "../src/server/runtime";
import { createJsonToolResultFormatter } from "../src/server/tool-results";

it("executes only the displayed request and refuses incomplete or sensitive approvals", async () => {
	const server = new McpServer({ name: "approval-test", version: "1" });
	const runtime = createSenlyMcpRuntime({
		mode: "operate",
		baseUrl: "https://merchant.test/billing",
		bearerToken: "configured_secret",
		fetchImplementation: async (url, init) => {
			executed.push([
				String(url),
				init?.body,
				new Headers(init?.headers).get("idempotency-key"),
			]);
			return Response.json({ ok: true });
		},
	});
	const request = createGuardedRequester(
		server,
		runtime,
		createJsonToolResultFormatter(runtime.redactor),
	);
	const [a, b] = InMemoryTransport.createLinkedPair();
	const client = new Client(
		{ name: "reviewer", version: "1" },
		{ capabilities: { elicitation: {} } },
	);
	const messages: string[] = [];
	const executed: unknown[] = [];
	const input = {
		toolName: "senly_call_api",
		method: "POST",
		path: "/plugins/charge",
		dryRun: false,
		query: { recipient: "original" },
		body: { terms: { amount: 125, currency: "KES" } },
		idempotencyKey: "purchase-1",
	};
	const originalBody = JSON.stringify(input.body);
	client.setRequestHandler(ElicitRequestSchema, async ({ params }) => {
		messages.push(params.message);
		input.body.terms.amount = 999;
		input.query.recipient = "changed";
		input.idempotencyKey = "purchase-2";
		return { action: "accept", content: { approved: true } };
	});
	await Promise.all([server.connect(b), client.connect(a)]);
	try {
		for (const extra of [
			{ body: { note: "x".repeat(2100), terms: { amount: 999 } } },
			{ body: { nested: { api_key: "private_value" } } },
			{ query: { token: "private_value" } },
			{ body: { memo: "configured_secret" } },
			{ path: "/pay/private_value" },
		]) {
			const result = await request({ ...input, ...extra });
			expect(result.isError).toBe(true);
			expect(JSON.stringify(result)).toContain("incomplete");
			expect(JSON.stringify(result)).not.toContain("private_value");
		}
		expect(messages).toHaveLength(0);
		expect(executed).toHaveLength(0);
		expect((await request(input)).isError).toBe(false);
		expect(messages).toHaveLength(1);
		for (const term of [
			"https://merchant.test/billing/plugins/charge",
			"recipient",
			"original",
			"purchase-1",
			originalBody,
		])
			expect(messages[0]).toContain(term);
		expect(executed).toEqual([
			[
				"https://merchant.test/billing/plugins/charge?recipient=original",
				originalBody,
				"purchase-1",
			],
		]);
	} finally {
		await client.close();
		await server.close();
	}
});

it("pins mutable terms before approval and keeps the same retry key when they change", async () => {
	const server = new McpServer({ name: "terms", version: "1" });
	let amount = 100;
	let supported = true;
	const writes: { body: unknown; key: string | null }[] = [];
	const prompts: string[] = [];
	const runtime = createSenlyMcpRuntime({
		mode: "operate",
		baseUrl: "https://merchant.test",
		fetchImplementation: async (_, init) => {
			if (init?.method === "GET")
				return Response.json(
					{
						amount,
						currency: "KES",
						amount_due: amount,
						payment_method_id: "pm_" + amount,
						phone_number: "+254711111" + amount,
					},
					{
						headers: supported
							? {
									"Senly-Confirmation-Precondition": "amount-currency-v1",
									"Senly-Payout-Precondition": "recipient-v1",
								}
							: {},
					},
				);
			const body = JSON.parse(String(init?.body));
			writes.push({
				body,
				key: new Headers(init?.headers).get("idempotency-key"),
			});
			return Response.json(
				{},
				{
					status:
						body.expected_money?.amount !== undefined &&
						body.expected_money.amount !== amount
							? 409
							: 200,
				},
			);
		},
	});
	const request = createGuardedRequester(
		server,
		runtime,
		createJsonToolResultFormatter(runtime.redactor),
	);
	const [a, b] = InMemoryTransport.createLinkedPair();
	const client = new Client(
		{ name: "reviewer", version: "1" },
		{ capabilities: { elicitation: {} } },
	);
	client.setRequestHandler(ElicitRequestSchema, async ({ params }) => {
		prompts.push(params.message);
		amount += 100;
		return { action: "accept", content: { approved: true } };
	});
	await Promise.all([server.connect(b), client.connect(a)]);
	const confirm = {
		toolName: "senly_call_api",
		method: "POST",
		path: "/payment_intents/pi/confirm",
		body: { phone_number: "+254711111111" },
		dryRun: false,
	};
	try {
		for (const expected of [100, 200]) {
			expect((await request(confirm)).isError).toBe(true);
			expect(writes.at(-1)?.body).toEqual({
				...confirm.body,
				expected_money: { amount: expected, currency: "KES" },
			});
			expect(prompts.at(-1)).toContain(JSON.stringify(writes.at(-1)?.body));
		}
		expect(writes[0]?.key).toBeTruthy();
		expect(writes[1]?.key).toBe(writes[0]?.key);
		expect(
			(await request({ ...confirm, path: "/invoices/in/pay", body: {} }))
				.isError,
		).toBe(false);
		expect(writes.at(-1)?.body).toEqual({
			amount: 300,
			payment_method_id: "pm_300",
		});
		expect(
			(
				await request({
					...confirm,
					path: "/refunds",
					body: { payment_intent_id: "pi" },
				})
			).isError,
		).toBe(false);
		expect(writes.at(-1)?.body).toEqual({
			payment_intent_id: "pi",
			amount: 400,
		});
		const payout = {
			...confirm,
			path: "/payouts",
			body: { customer_id: "cus_1", amount: 500, currency: "KES" },
		};
		expect((await request(payout)).isError).toBe(false);
		expect(writes.at(-1)?.body).toEqual({
			...payout.body,
			expected_phone_number: "+254711111500",
		});
		expect(prompts.at(-1)).toContain("+254711111500");
		supported = false;
		expect((await request(payout)).isError).toBe(true);
		expect((await request(confirm)).isError).toBe(true);
		expect(prompts).toHaveLength(5);
		expect(writes).toHaveLength(5);
	} finally {
		await client.close();
		await server.close();
	}
});
