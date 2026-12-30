import OpenAI from "openai";
import { expect, test } from "vitest";

import { Ingestion } from "../src/index";
import { LLMStrategy } from "../src/strategies/llm/index";
import { fakeBilling } from "./fake-billing";

const chunk =
	'{"id":"c1","object":"chat.completion.chunk","created":0,"model":"chat-雪","choices":[],';
const usage =
	'"usage":{"prompt_tokens":12,"completion_tokens":5,"total_tokens":17}}';

test.each([
	["CR-only events", `data: ${chunk}${usage}\r\rdata: [DONE]\r\r`],
	[
		"a multiline event with split CRLF and UTF-8",
		`data:${chunk}\r\n: keep-alive\r\ndata: ${usage}\r\n\r\ndata: [DONE]\n\n`,
	],
])("OpenAI meters %s once and preserves every byte", async (_name, body) => {
	const bytes = new TextEncoder().encode(body);
	const stream = new ReadableStream<Uint8Array>({
		start(controller) {
			for (const byte of bytes) controller.enqueue(Uint8Array.of(byte));
			controller.close();
		},
	});
	const sdk = new OpenAI({
		apiKey: "test",
		fetch: async () =>
			new Response(stream, {
				headers: { "content-type": "text/event-stream" },
			}),
	});
	const fake = fakeBilling();
	const ingestion = Ingestion({ billing: fake.billing });
	const client = ingestion
		.strategy(new LLMStrategy(sdk))
		.ingest("ai.usage")
		.client({ externalCustomerId: "user_123" });
	const response = await client.chat.completions
		.create({
			model: "chat",
			messages: [{ role: "user", content: "Hi" }],
			stream: true,
		})
		.asResponse();
	const received = new Uint8Array(await response.arrayBuffer());
	await ingestion.close();

	expect(received).toEqual(bytes);
	expect(fake.events()).toHaveLength(1);
	expect(fake.events()[0]?.properties).toMatchObject({
		model: "chat-雪",
		input_tokens: 12,
		output_tokens: 5,
		total_tokens: 17,
	});
});
