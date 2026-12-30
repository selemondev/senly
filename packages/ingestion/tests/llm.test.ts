import { runInNewContext } from "node:vm";

import Anthropic from "@anthropic-ai/sdk";
import { chat } from "@tanstack/ai";
import { fakeText } from "@tanstack/ai/testing";
import { generateText, streamText } from "ai";
import { convertArrayToReadableStream, MockLanguageModelV4 } from "ai/test";
import OpenAI from "openai";
import { expect, test } from "vitest";

import { Ingestion, type JsonValue } from "../src/index";
import { textOf } from "../src/json";
import { LLMStrategy } from "../src/strategies/llm/index";
import { fakeBilling } from "./fake-billing";

const usage = {
	inputTokens: { total: 58, noCache: 50, cacheRead: 8, cacheWrite: undefined },
	outputTokens: { total: 19, text: 15, reasoning: 4 },
};
const finishReason = { unified: "stop" as const, raw: "stop" };

const model = () =>
	new MockLanguageModelV4({
		provider: "openai.responses",
		modelId: "gpt-4.1-nano",
		doGenerate: {
			content: [{ type: "text", text: "Chicago" }],
			finishReason,
			usage,
			warnings: [],
		},
		doStream: {
			stream: convertArrayToReadableStream([
				{ type: "stream-start", warnings: [] },
				{ type: "text-start", id: "1" },
				{ type: "text-delta", id: "1", delta: "Chicago" },
				{ type: "text-end", id: "1" },
				{ type: "finish", finishReason, usage },
			]),
		},
	});

test("generateText and streamText through the wrapped model each send their token usage", async () => {
	const fake = fakeBilling();
	const ingestion = Ingestion({ billing: fake.billing });
	const llm = ingestion.strategy(new LLMStrategy(model())).ingest("ai.usage");
	const wrapped = llm.client({ externalCustomerId: "user_123" });

	const generated = await generateText({
		model: wrapped,
		prompt: "Windy city?",
	});
	const streamed = streamText({ model: wrapped, prompt: "Windy city?" });
	expect(await streamed.text).toBe("Chicago");
	await ingestion.close();

	expect(generated.text).toBe("Chicago");
	expect(wrapped.modelId).toBe("gpt-4.1-nano");
	expect(fake.events().map((event) => event.properties)).toEqual([
		{
			input_tokens: 58,
			output_tokens: 19,
			total_tokens: 77,
			cached_input_tokens: 8,
			reasoning_tokens: 4,
			vendor: "openai.responses",
			model: "gpt-4.1-nano",
			device: "default",
			strategy: "llm",
		},
		expect.objectContaining({ total_tokens: 77, strategy: "llm" }),
	]);
	expect(fake.events()[0]).toMatchObject({
		external_customer_id: "user_123",
		event_name: "ai.usage",
	});
});

type Payload = { [key: string]: JsonValue };

const sse = (events: readonly Payload[], done = "data: [DONE]\n\n") =>
	new Response(
		`${events
			.map((event) => {
				const type = textOf(event.type);
				return `${type ? `event: ${type}\n` : ""}data: ${JSON.stringify(event)}\n\n`;
			})
			.join("")}${done}`,
		{ headers: { "content-type": "text/event-stream" } },
	);

const json = (body: Payload) =>
	new Response(JSON.stringify(body), {
		headers: { "content-type": "application/json" },
	});

const llmIngestion = () => {
	const fake = fakeBilling();
	return { fake, ingestion: Ingestion({ billing: fake.billing }) };
};

test("a model from another JavaScript context records numeric token counts", async () => {
	const sdk = runInNewContext(`new class {
		provider = "vendor";
		modelId = "example";
		async doGenerate() {
			return { usage: {
				inputTokens: { total: 5, cacheRead: 2 },
				outputTokens: { total: 7, reasoning: 1 }
			} };
		}
		async doStream() {}
	}`);
	const { fake, ingestion } = llmIngestion();
	const wrapped = ingestion
		.strategy(new LLMStrategy(sdk))
		.ingest("ai.usage")
		.client({ externalCustomerId: "user_123" });
	await wrapped.doGenerate();
	await ingestion.close();

	expect(fake.events().map((event) => event.properties)).toEqual([
		expect.objectContaining({
			input_tokens: 5,
			output_tokens: 7,
			total_tokens: 12,
			cached_input_tokens: 2,
			reasoning_tokens: 1,
		}),
	]);
});

test("an OpenAI client sends usage for chat completions, streamed chat completions and responses", async () => {
	const requests: string[] = [];
	const openAIFetch = async (
		input: string | URL | Request,
		init?: RequestInit,
	) => {
		const url = String(input);
		const body = String(init?.body ?? "");
		requests.push(body);
		const usage = {
			prompt_tokens: 58,
			completion_tokens: 19,
			total_tokens: 77,
			prompt_tokens_details: { cached_tokens: 8 },
			completion_tokens_details: { reasoning_tokens: 4 },
		};
		if (url.endsWith("/responses")) {
			return json({
				id: "resp_1",
				object: "response",
				created_at: 0,
				status: "completed",
				model: "gpt-4.1-nano",
				output: [
					{
						type: "message",
						id: "msg_1",
						status: "completed",
						role: "assistant",
						content: [
							{ type: "output_text", text: "Chicago", annotations: [] },
						],
					},
				],
				usage: {
					input_tokens: 30,
					output_tokens: 10,
					total_tokens: 40,
					input_tokens_details: { cached_tokens: 0 },
					output_tokens_details: { reasoning_tokens: 0 },
				},
			});
		}
		const chunk = {
			id: "c1",
			object: "chat.completion.chunk",
			created: 0,
			model: "gpt-4.1-nano",
		};
		if (JSON.parse(body).stream) {
			const withUsage = JSON.parse(body).stream_options?.include_usage === true;
			return sse([
				{
					...chunk,
					choices: [
						{ index: 0, delta: { content: "Chicago" }, finish_reason: "stop" },
					],
				},
				...(withUsage ? [{ ...chunk, choices: [], usage }] : []),
			]);
		}
		return json({
			...chunk,
			object: "chat.completion",
			choices: [
				{
					index: 0,
					message: { role: "assistant", content: "Chicago" },
					finish_reason: "stop",
				},
			],
			usage,
		});
	};
	const { fake, ingestion } = llmIngestion();
	const client = ingestion
		.strategy(
			new LLMStrategy(new OpenAI({ apiKey: "test", fetch: openAIFetch })),
		)
		.ingest("ai.usage")
		.client({ externalCustomerId: "user_123" });

	const messages = [{ role: "user" as const, content: "Windy city?" }];
	await client.chat.completions.create({ model: "gpt-4.1-nano", messages });
	const stream = await client.chat.completions.create({
		model: "gpt-4.1-nano",
		messages,
		stream: true,
	});
	for await (const _chunk of stream) {
		// drain
	}
	const response = await client.responses.create({
		model: "gpt-4.1-nano",
		input: "Windy city?",
	});
	await ingestion.close();

	expect(response.output_text).toBe("Chicago");
	expect(JSON.parse(requests[1] ?? "{}").stream_options).toEqual({
		include_usage: true,
	});
	expect(
		fake
			.events()
			.map((event) => [
				event.properties.vendor,
				event.properties.input_tokens,
				event.properties.output_tokens,
				event.properties.cached_input_tokens,
				event.properties.reasoning_tokens,
			]),
	).toEqual([
		["openai", 58, 19, 8, 4],
		["openai", 58, 19, 8, 4],
		["openai", 30, 10, 0, 0],
	]);
});

test("an Anthropic client sends usage for messages and streamed messages", async () => {
	const message = {
		id: "msg_1",
		type: "message",
		role: "assistant",
		model: "claude-sonnet-4-5",
		content: [{ type: "text", text: "Chicago" }],
		stop_reason: "end_turn",
		stop_sequence: null,
		usage: {
			input_tokens: 50,
			output_tokens: 19,
			cache_read_input_tokens: 8,
			cache_creation_input_tokens: 2,
		},
	};
	const anthropicFetch = async (
		_input: string | URL | Request,
		init?: RequestInit,
	) => {
		if (!JSON.parse(String(init?.body ?? "{}")).stream) return json(message);
		return sse(
			[
				{
					type: "message_start",
					message: {
						...message,
						content: [],
						usage: { ...message.usage, output_tokens: 1 },
					},
				},
				{
					type: "content_block_start",
					index: 0,
					content_block: { type: "text", text: "" },
				},
				{
					type: "content_block_delta",
					index: 0,
					delta: { type: "text_delta", text: "Chicago" },
				},
				{ type: "content_block_stop", index: 0 },
				{
					type: "message_delta",
					delta: { stop_reason: "end_turn", stop_sequence: null },
					usage: { output_tokens: 19 },
				},
				{ type: "message_stop" },
			],
			"",
		);
	};
	const { fake, ingestion } = llmIngestion();
	const client = ingestion
		.strategy(
			new LLMStrategy(new Anthropic({ apiKey: "test", fetch: anthropicFetch })),
		)
		.ingest("ai.usage")
		.client({ externalCustomerId: "user_123" });

	const request = {
		model: "claude-sonnet-4-5",
		max_tokens: 64,
		messages: [{ role: "user" as const, content: "Windy city?" }],
	};
	await client.messages.create(request);
	const streamed = await client.messages.stream(request).finalMessage();
	await ingestion.close();

	expect(streamed.content[0]).toMatchObject({ text: "Chicago" });
	expect(
		fake
			.events()
			.map((event) => [
				event.properties.vendor,
				event.properties.model,
				event.properties.input_tokens,
				event.properties.output_tokens,
				event.properties.cached_input_tokens,
			]),
	).toEqual([
		["anthropic", "claude-sonnet-4-5", 60, 19, 8],
		["anthropic", "claude-sonnet-4-5", 60, 19, 8],
	]);
});

test("a TanStack AI adapter sends usage when a chat run finishes", async () => {
	const { fake, ingestion } = llmIngestion();
	const adapter = fakeText();
	adapter.setResponses([{ text: "Chicago" }]);
	const wrapped = ingestion
		.strategy(new LLMStrategy(adapter))
		.ingest("ai.usage")
		.client({ externalCustomerId: "user_123" });

	let text = "";
	for await (const chunk of chat({
		adapter: wrapped,
		threadId: "thread_1",
		messages: [{ role: "user", content: "Windy city?" }],
	})) {
		if (chunk.type === "TEXT_MESSAGE_CONTENT") text += chunk.delta;
	}
	await ingestion.close();

	expect(text).toBe("Chicago");
	const [event] = fake.events();
	expect(fake.events()).toHaveLength(1);
	expect(event?.properties).toMatchObject({
		vendor: "fake",
		model: "fake-model",
	});
	expect(Number(event?.properties.input_tokens)).toBeGreaterThan(0);
	expect(event?.properties.total_tokens).toBe(
		Number(event?.properties.input_tokens) +
			Number(event?.properties.output_tokens),
	);
});

test("streamed SSE metering flushes a final data line that ends without a trailing newline", async () => {
	const { fake, ingestion } = llmIngestion();
	const openai = new OpenAI({
		apiKey: "test",
		fetch: async () =>
			new Response(
				`data: ${JSON.stringify({ id: "chatcmpl_eof", object: "chat.completion.chunk", created: 0, model: "gpt-4.1-nano", choices: [{ index: 0, delta: { content: "Hi" }, finish_reason: null }] })}\n\ndata: ${JSON.stringify({ id: "chatcmpl_eof", object: "chat.completion.chunk", created: 0, model: "gpt-4.1-nano", choices: [], usage: { prompt_tokens: 12, completion_tokens: 5, total_tokens: 17 } })}`,
				{ headers: { "content-type": "text/event-stream" } },
			),
	});
	const wrapped = ingestion
		.strategy(new LLMStrategy(openai))
		.ingest("ai.usage")
		.client({ externalCustomerId: "user_eof" });

	const stream = await wrapped.chat.completions.create({
		model: "gpt-4.1-nano",
		messages: [{ role: "user", content: "Hi" }],
		stream: true,
	});
	for await (const _chunk of stream) {
	}
	await ingestion.close();

	expect(fake.events()).toHaveLength(1);
	expect(fake.events()[0]?.properties).toMatchObject({
		input_tokens: 12,
		output_tokens: 5,
		total_tokens: 17,
		model: "gpt-4.1-nano",
	});
});

test.each([
	["an unsupported SDK client", { models: { generateContent: () => {} } }],
	["a chat client unrelated to TanStack", { chat() {}, chatStream() {} }],
	["a non-text adapter", Object.assign(fakeText(), { kind: "image" })],
	[
		"an adapter without a model name",
		Object.assign(fakeText(), { model: null }),
	],
	["an invalid chatStream", Object.assign(fakeText(), { chatStream: false })],
	[
		"an invalid structuredOutput",
		Object.assign(fakeText(), { structuredOutput: null }),
	],
	[
		"an invalid structuredOutputStream",
		Object.assign(fakeText(), { structuredOutputStream: true }),
	],
	["an invalid doGenerate", { ...model(), doGenerate: null }],
	["an invalid doStream", { ...model(), doStream: false }],
	["a model without a provider", { ...model(), provider: undefined }],
	[
		"an OpenAI client with invalid withOptions",
		{ chat: {}, responses: {}, withOptions: 1 },
	],
	[
		"an Anthropic client with invalid withOptions",
		{ messages: {}, withOptions: null },
	],
	["a missing chat resource", { chat: null, responses: {}, withOptions() {} }],
	["a missing messages resource", { messages: undefined, withOptions() {} }],
	["a model without doStream", { doGenerate: () => {} }],
	["a model ID string", "openai/gpt-4.1-nano"],
	["null", null],
])(
	"LLMStrategy refuses %s instead of leaving its calls unmetered",
	(_name, model) => {
		expect(() => Reflect.construct(LLMStrategy, [model])).toThrow(
			"LLMStrategy cannot meter this model",
		);
	},
);
