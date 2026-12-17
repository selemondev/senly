import { openai } from "@ai-sdk/openai";
import { Ingestion } from "@senlys/ingestion";
import { LLMStrategy } from "@senlys/ingestion/llm";
import { generateText } from "ai";

import { billing } from "./billing";

const llm = Ingestion({ billing })
	.strategy(new LLMStrategy(openai("gpt-4.1-nano")))
	.ingest("ai.usage");

export async function answer(userId: string, prompt: string) {
	const model = llm.client({ externalCustomerId: userId });
	const { text } = await generateText({ model, prompt });
	return text;
}
