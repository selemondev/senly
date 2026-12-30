import Anthropic from "@anthropic-ai/sdk";
import OpenAI from "openai";
import { expect, test } from "vitest";

import { Ingestion } from "../src/index";
import { LLMStrategy, type LLMModel } from "../src/strategies/llm/index";
import { fakeBilling } from "./fake-billing";

function setup(maxPending = 100) {
	const sink = fakeBilling();
	const errors: string[] = [];
	const ingestion = Ingestion({
		billing: sink.billing,
		maxPending,
		onError: (error) => errors.push(error.code),
	});
	const wrap = <Model extends LLMModel>(
		client: Model,
		externalCustomerId = "alice",
	) =>
		ingestion
			.strategy(new LLMStrategy(client))
			.ingest("ai.usage")
			.client({ externalCustomerId });
	return { wrap, ingestion, errors, ...sink };
}

const usage = { inputTokens: 5, outputTokens: 7 };
const model = {
	provider: "vendor",
	modelId: "example",
	async doGenerate() {
		return { usage };
	},
	async doStream() {
		return { stream: new ReadableStream<{ type: string }>() };
	},
};
const prompt = {
	model: "example",
	messages: [{ role: "user" as const, content: "Hello" }],
};
const completion = {
	id: "chatcmpl_1",
	model: "example",
	object: "chat.completion",
	created: 1,
	choices: [],
	usage: { prompt_tokens: 5, completion_tokens: 7, total_tokens: 12 },
};

test("a frozen model can be shared by customers but a metered model cannot be wrapped again", async () => {
	const { wrap, ingestion, events } = setup();
	const original = Object.freeze({ ...model });
	const alice = wrap(original);
	const bob = wrap(original, "bob");
	await Promise.all([
		alice.doGenerate(),
		bob.doGenerate(),
		original.doGenerate(),
	]);
	expect(() => wrap(alice)).toThrow(TypeError);
	expect(() => wrap({ ...alice }, "bob")).toThrow(TypeError);
	await ingestion.close();
	expect(
		events().map((e) => [e.external_customer_id, e.properties.total_tokens]),
	).toEqual([
		["alice", 12],
		["bob", 12],
	]);
});

test("another customer cannot reuse a metered SDK or its options clone", async () => {
	const { wrap, ingestion, events } = setup();
	const openai = new OpenAI({
		apiKey: "test",
		fetch: async () => Response.json(completion),
	});
	const alice = wrap(openai);
	expect(() => wrap(alice, "bob")).toThrow(TypeError);
	expect(() => wrap(alice.withOptions({ maxRetries: 0 }), "bob")).toThrow(
		TypeError,
	);
	await alice.chat.completions.create(prompt);
	await openai.chat.completions.create(prompt);
	await ingestion.close();
	expect(events().map((e) => e.external_customer_id)).toEqual(["alice"]);
});

test("shutdown drains a full queue and waits for a running generation, including on repeated close", async () => {
	const { wrap, ingestion, events, errors, calls } = setup(1);
	const { promise, resolve } = Promise.withResolvers<void>();
	const client = wrap({
		...model,
		async doGenerate() {
			await promise;
			return { usage };
		},
	});
	await wrap(model).doGenerate();
	const inFlight = client.doGenerate();
	const closing = ingestion.close();
	const again = ingestion.close();
	await Promise.resolve();
	await Promise.resolve();
	resolve();
	await Promise.all([closing, again, inFlight]);
	expect(events()).toHaveLength(2);
	expect(calls).toHaveLength(2);
	expect(errors).toEqual([]);
	await expect(client.doGenerate()).rejects.toThrow("closed");
});

test("shutdown waits through SDK retries and rejects later requests before transport", async () => {
	const { wrap, ingestion, events } = setup();
	let attempts = 0;
	const original = new OpenAI({
		apiKey: "test",
		fetch: async () =>
			++attempts === 1
				? Response.json(
						{ error: { message: "retry" } },
						{ status: 503, headers: { "retry-after-ms": "1" } },
					)
				: Response.json(completion),
	});
	const sdk = wrap(original).withOptions({ maxRetries: 1 });
	const request = sdk.chat.completions.create(prompt);
	const closing = ingestion.close();
	const { data } = await request.withResponse();
	await closing;
	expect(data.usage?.total_tokens).toBe(12);
	expect(events().map((e) => e.properties.total_tokens)).toEqual([12]);
	await expect(async () => sdk.chat.completions.create(prompt)).rejects.toThrow(
		"closed",
	);
	expect(attempts).toBe(2);
});

test("aborting the shutdown wait flushes completed calls and reports an abandoned stream", async () => {
	const { wrap, ingestion, events, errors } = setup();
	const client = wrap(model);
	await client.doGenerate();
	const { stream } = await client.doStream();
	const controller = new AbortController();
	const closing = ingestion.close({ signal: controller.signal });
	controller.abort();
	await closing;
	expect(errors).toEqual(["SEND_FAILED"]);
	expect(events()).toHaveLength(1);
	await stream.cancel();
});

test("a caller cannot supply token usage in a cancellation reason", async () => {
	const { wrap, ingestion, events, errors } = setup();
	const { stream } = await wrap(model).doStream();
	const closing = ingestion.close();
	await stream.cancel({ usage });
	await closing;
	expect(events()).toHaveLength(0);
	expect(errors).toEqual(["INVALID_READING"]);
});

test("each stream records usage once even if the provider repeats its terminal frame", async () => {
	const { wrap, ingestion, events, errors } = setup();
	const frame = { ...completion, object: "chat.completion.chunk" };
	const chunk = "data: " + JSON.stringify(frame) + "\n\n";
	const sdk = wrap(
		new OpenAI({
			apiKey: "test",
			fetch: async () =>
				new Response(chunk + chunk + "data: [DONE]\n\n", {
					headers: { "content-type": "text/event-stream" },
				}),
		}),
	);
	const chunks = await Array.fromAsync(
		await sdk.chat.completions.create({ ...prompt, stream: true }),
	);
	expect(chunks).toHaveLength(2);
	await ingestion.close();
	expect(events().map((e) => e.properties.total_tokens)).toEqual([12]);
	expect(errors).toEqual([]);
});

test.each([0, 2])(
	"Anthropic records a final delta once with %s stop frames",
	async (stops) => {
		const { wrap, ingestion, events, errors } = setup();
		const frames = [
			{
				type: "message_start",
				message: {
					id: "msg_1",
					content: [],
					model: "example",
					usage: { input_tokens: 5, output_tokens: 1 },
				},
			},
			{
				type: "message_delta",
				delta: { stop_reason: "end_turn" },
				usage: { output_tokens: 7 },
			},
			...Array.from({ length: stops }, () => ({ type: "message_stop" })),
		];
		const response = frames
			.map(
				(frame) =>
					"event: " + frame.type + "\ndata: " + JSON.stringify(frame) + "\n\n",
			)
			.join("");
		const sdk = wrap(
			new Anthropic({
				apiKey: "test",
				fetch: async () =>
					new Response(response, {
						headers: { "content-type": "text/event-stream" },
					}),
			}),
		);
		await Array.fromAsync(
			await sdk.messages.create({ ...prompt, max_tokens: 20, stream: true }),
		);
		await ingestion.close();
		expect(events().map((e) => e.properties.total_tokens)).toEqual([12]);
		expect(errors).toEqual([]);
	},
);

test("absent or invalid Anthropic counts cannot create a zero or a discounted event", async () => {
	const { wrap, ingestion, events, errors } = setup();
	const reports = [
		undefined,
		{ input_tokens: 5, output_tokens: 7, cache_creation_input_tokens: -3 },
		{ input_tokens: 0, output_tokens: 0 },
	];
	const client = wrap(
		new Anthropic({
			apiKey: "test",
			fetch: async () =>
				Response.json({
					type: "message",
					model: "example",
					content: [],
					usage: reports.shift(),
				}),
		}),
	);
	for (let i = 0; i < 3; i++)
		await client.messages.create({ ...prompt, max_tokens: 20 });
	await ingestion.close();
	expect(events().map((e) => e.properties.total_tokens)).toEqual([0]);
	expect(errors).toEqual(["INVALID_READING", "INVALID_READING"]);
});

test("aborting an unread OpenAI stream releases shutdown without waiting for another read", async () => {
	const { wrap, ingestion, events, errors } = setup();
	const client = wrap(
		new OpenAI({
			apiKey: "test",
			fetch: async (_url, init) =>
				new Response(
					new ReadableStream<Uint8Array>({
						start(controller) {
							controller.enqueue(
								new TextEncoder().encode('data: {"choices":[]}\n\n'),
							);
							init?.signal?.addEventListener("abort", () =>
								controller.error(new Error("stop")),
							);
						},
					}),
					{ headers: { "content-type": "text/event-stream" } },
				),
		}),
	);
	const stream = await client.chat.completions.create({
		...prompt,
		stream: true,
	});
	stream.controller.abort();
	await ingestion.close();
	expect(errors).toEqual(["INVALID_READING"]);
	expect(events()).toHaveLength(0);
});

function backgroundClient(statuses: string[]) {
	return new OpenAI({
		apiKey: "test",
		fetch: async (_url, init) => {
			const status =
				init?.method === "POST" ? "queued" : (statuses.shift() ?? "completed");
			return Response.json({
				object: "response",
				id: "resp_1",
				model: "example",
				output: [],
				background: true,
				status,
				usage:
					status === "completed"
						? { input_tokens: 5, output_tokens: 7, total_tokens: 12 }
						: null,
			});
		},
	});
}

const backgroundRequest = {
	model: "example",
	input: "Hello",
	background: true,
} as const;

test("only the originating customer records background usage, even on concurrent and repeated retrievals", async () => {
	const { wrap, ingestion, events, errors } = setup();
	const original = backgroundClient(["completed", "completed", "in_progress"]);
	const client = wrap(original);
	await client.responses.retrieve("resp_unknown");
	const result = await client.responses.create(backgroundRequest);
	await wrap(original, "bob").responses.retrieve(result.id);
	await client.responses.retrieve(result.id);
	expect(ingestion.stats().pendingEvents).toBe(0);
	const fresh = wrap(backgroundClient([]));
	await Promise.all([
		fresh.responses.retrieve(result.id),
		client.responses.retrieve(result.id),
	]);
	await client.responses.retrieve(result.id);
	await ingestion.close();
	expect(
		events().map((e) => [e.external_customer_id, e.properties.total_tokens]),
	).toEqual([["alice", 12]]);
	expect(errors).toEqual([]);
});

test("a full queue leaves background usage available for another retrieval", async () => {
	const { wrap, ingestion, events, errors } = setup(1);
	const client = wrap(backgroundClient([]));
	const result = await client.responses.create(backgroundRequest);
	await wrap(model).doGenerate();
	await client.responses.retrieve(result.id);
	await ingestion.flush();
	await client.responses.retrieve(result.id);
	await ingestion.close();
	expect(events().map((e) => e.properties.vendor)).toEqual([
		"vendor",
		"openai",
	]);
	expect(errors).toEqual(["QUEUE_FULL"]);
});

test("shutdown reports background responses with no final lookup and never bills an estimate", async () => {
	const { wrap, ingestion, events, errors } = setup();
	const client = wrap(backgroundClient([]));
	await client.responses.create(backgroundRequest);
	await ingestion.close();
	expect(errors).toEqual(["INVALID_READING"]);
	expect(events()).toHaveLength(0);
});

test("a cancelled background response without counts is reported once, even after another lookup", async () => {
	const { wrap, ingestion, events, errors } = setup();
	const client = wrap(backgroundClient(["cancelled"]));
	const result = await client.responses.create(backgroundRequest);
	await client.responses.retrieve(result.id);
	await client.responses.retrieve(result.id);
	await ingestion.close();
	expect(errors).toEqual(["INVALID_READING"]);
	expect(events()).toHaveLength(0);
});

test("invalid token counts never reach the billing sink", async () => {
	const { wrap, ingestion, events, errors } = setup();
	for (const invalid of [
		{ inputTokens: -1, outputTokens: 3 },
		{ inputTokens: 1.5, outputTokens: 2 },
		{ inputTokens: 5, outputTokens: 7, totalTokens: 11 },
		{ inputTokens: Number.MAX_SAFE_INTEGER, outputTokens: 1 },
		{ inputTokens: 5, outputTokens: 7, cachedInputTokens: 6 },
		{
			inputTokens: 9,
			outputTokens: undefined,
			reasoningTokens: 2,
			totalTokens: 10,
		},
		{
			inputTokens: undefined,
			outputTokens: 9,
			cachedInputTokens: 2,
			totalTokens: 10,
		},
		{
			inputTokens: undefined,
			outputTokens: undefined,
			cachedInputTokens: 6,
			reasoningTokens: 5,
			totalTokens: 10,
		},
	]) {
		const client = wrap({
			...model,
			async doGenerate() {
				return { usage: invalid };
			},
		});
		await client.doGenerate();
	}
	await ingestion.close();
	expect(events()).toHaveLength(0);
	expect(errors).toEqual(Array(8).fill("INVALID_READING"));
});

test("partial token counts can account for the exact total without double counting cached input", async () => {
	const { wrap, ingestion, events, errors } = setup();
	const client = wrap({
		...model,
		async doGenerate() {
			return {
				usage: {
					inputTokens: 9,
					cachedInputTokens: 7,
					outputTokens: undefined,
					reasoningTokens: 1,
					totalTokens: 10,
				},
			};
		},
	});
	await client.doGenerate();
	await ingestion.close();
	expect(events().map((event) => event.properties.total_tokens)).toEqual([10]);
	expect(errors).toEqual([]);
});
