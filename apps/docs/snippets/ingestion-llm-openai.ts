import { Ingestion } from "@senly/ingestion";
import { LLMStrategy } from "@senly/ingestion/llm";
import OpenAI from "openai";

import { billing } from "./billing";

const llm = Ingestion({ billing })
	.strategy(new LLMStrategy(new OpenAI()))
	.ingest("ai.usage");

export async function answer(userId: string, question: string) {
	const openai = llm.client({ externalCustomerId: userId });
	const response = await openai.responses.create({
		model: "gpt-4.1-nano",
		input: question,
	});
	return response.output_text;
}
