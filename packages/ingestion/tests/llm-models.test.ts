import { expect, test } from "vitest";

import { Ingestion } from "../src/index";
import { LLMStrategy, type LLMModel } from "../src/strategies/llm/index";
import { fakeBilling } from "./fake-billing";

function metered<Model extends LLMModel>(model: Model) {
	const fake = fakeBilling();
	const problems: string[] = [];
	const ingestion = Ingestion({
		billing: fake.billing,
		onError: (error) => problems.push(error.code),
	});
	const client = ingestion
		.strategy(new LLMStrategy(model))
		.ingest("ai.usage")
		.client({ externalCustomerId: "user" });
	return { client, ingestion, problems, events: fake.events };
}

const textAdapter = {
	kind: "text",
	name: "router",
	model: "default",
	async *chatStream() {
		yield { type: "RUN_FINISHED" };
	},
	async structuredOutput() {
		return { data: 42 };
	},
} as const;

test("TanStack adds each row's own total and preserves the reported model and token details", async () => {
	const chunk = {
		type: "RUN_FINISHED",
		usage: [
			{
				provider: "acme",
				model: "large",
				inputTokens: 10,
				outputTokens: 2,
				totalTokens: 12,
				cachedInputTokens: 3,
			},
			{
				provider: "acme",
				model: "large",
				inputTokens: 3,
				outputTokens: 2,
				reasoningTokens: 1,
			},
		],
		rawEvent: 123n,
	};
	const { client, ingestion, events } = metered({
		...textAdapter,
		async *chatStream() {
			yield chunk;
			yield chunk;
		},
	});
	const chunks = await Array.fromAsync(client.chatStream());
	await ingestion.close();
	expect(chunks).toEqual([chunk, chunk]);
	expect(events()).toHaveLength(1);
	expect(events()[0]?.properties).toMatchObject({
		vendor: "acme",
		model: "large",
		input_tokens: 13,
		output_tokens: 4,
		total_tokens: 17,
		cached_input_tokens: 3,
		reasoning_tokens: 1,
	});
});

test("TanStack returns circular structured data unchanged and records a total without inventing a token split", async () => {
	const result = { usage: { totalTokens: 7 } };
	Object.assign(result, { data: result });
	const { client, ingestion, events } = metered({
		...textAdapter,
		async structuredOutput() {
			return result;
		},
	});
	expect(await client.structuredOutput()).toBe(result);
	await ingestion.close();
	expect(events()[0]?.properties).toMatchObject({ total_tokens: 7 });
	expect(events()[0]?.properties).not.toHaveProperty("input_tokens");
	expect(events()[0]?.properties).not.toHaveProperty("output_tokens");
});

test("TanStack reads hidden error usage and counts an error chunk followed by a throw only once", async () => {
	const usage = { promptTokens: 3, completionTokens: 1, totalTokens: 4 };
	const error = Object.defineProperty(new Error("refused"), "usage", {
		value: usage,
	});
	const { client, ingestion, events } = metered({
		...textAdapter,
		async structuredOutput() {
			throw error;
		},
		async *structuredOutputStream() {
			yield { type: "RUN_ERROR", usage };
			throw error;
		},
	});
	await expect(client.structuredOutput()).rejects.toBe(error);
	await expect(Array.fromAsync(client.structuredOutputStream())).rejects.toBe(
		error,
	);
	await ingestion.close();
	expect(events().map((event) => event.properties.total_tokens)).toEqual([
		4, 4,
	]);
});

test("an interrupted TanStack stream closes the adapter and reports the missing usage without billing", async () => {
	let closed = false;
	const { client, ingestion, events, problems } = metered({
		...textAdapter,
		async *chatStream() {
			try {
				yield { type: "TEXT_MESSAGE_CONTENT" };
				yield { type: "RUN_FINISHED", usage: { totalTokens: 1 } };
			} finally {
				closed = true;
			}
		},
	});
	const unused = client.chatStream();
	for await (const _ of client.chatStream()) break;
	await ingestion.close();
	expect(closed).toBe(true);
	expect(events()).toHaveLength(0);
	expect(problems).toEqual(["INVALID_READING"]);
	await expect(unused.next()).rejects.toThrow("closed");
});

const usage = {
	inputTokens: { total: undefined, noCache: 5, cacheRead: 2, cacheWrite: 0 },
	outputTokens: { total: undefined, text: 7, reasoning: 1 },
};
const model = {
	provider: "acme",
	modelId: "llm",
	async doGenerate() {
		return { usage };
	},
	async doStream() {
		return {
			stream: new ReadableStream({
				start(controller) {
					controller.enqueue({ type: "finish", usage });
					controller.enqueue({ type: "finish", usage });
					controller.close();
				},
			}),
		};
	},
};

test("AI SDK derives missing totals from a complete breakdown on both call paths", async () => {
	const { client, ingestion, events } = metered(model);
	await client.doGenerate();
	const { stream } = await client.doStream();
	await Array.fromAsync(stream);
	await ingestion.close();
	expect(events()).toHaveLength(2);
	for (const event of events())
		expect(event.properties).toMatchObject({
			input_tokens: 7,
			output_tokens: 8,
			total_tokens: 15,
			cached_input_tokens: 2,
			reasoning_tokens: 1,
		});
});

test("AI SDK reports incomplete token breakdowns without charging an assumed zero", async () => {
	const { client, ingestion, events, problems } = metered({
		...model,
		async doGenerate() {
			return { usage: { ...usage, inputTokens: { cacheRead: 2, noCache: 5 } } };
		},
	});
	await client.doGenerate();
	await ingestion.close();
	expect(events()).toHaveLength(0);
	expect(problems).toEqual(["INVALID_READING"]);
});
