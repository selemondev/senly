import { Ingestion } from "@senlys/ingestion";
import { LLMStrategy } from "@senlys/ingestion/llm";
import { chat } from "@tanstack/ai";
import { openaiText } from "@tanstack/ai-openai";

import { billing } from "./billing";

const llm = Ingestion({ billing })
	.strategy(new LLMStrategy(openaiText("gpt-4.1-nano")))
	.ingest("ai.usage");

export function answer(userId: string, threadId: string, question: string) {
	return chat({
		adapter: llm.client({ externalCustomerId: userId }),
		threadId,
		messages: [{ role: "user", content: question }],
	});
}
