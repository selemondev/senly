import { generateText, streamText } from "ai";
import { convertArrayToReadableStream, MockLanguageModelV4 } from "ai/test";
import { expect, test } from "vitest";

import { Ingestion } from "../src/index";
import { LLMStrategy } from "../src/strategies/llm";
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
