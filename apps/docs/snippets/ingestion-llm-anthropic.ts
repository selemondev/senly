import Anthropic from "@anthropic-ai/sdk";
import { Ingestion } from "@senlys/ingestion";
import { LLMStrategy } from "@senlys/ingestion/llm";

import { billing } from "./billing";

const llm = Ingestion({ billing })
	.strategy(new LLMStrategy(new Anthropic()))
	.ingest("ai.usage");

export async function answer(userId: string, question: string) {
	const anthropic = llm.client({ externalCustomerId: userId });
	const message = await anthropic.messages
		.stream({
			model: "claude-sonnet-4-5",
			max_tokens: 1024,
			messages: [{ role: "user", content: question }],
		})
		.finalMessage();
	return message.content;
}
