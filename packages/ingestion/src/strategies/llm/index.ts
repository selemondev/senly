import type { IngestionStrategy, StrategyContext } from "../../types";
import {
	isLanguageModel,
	type LanguageModelLike,
	meterLanguageModel,
} from "./ai-sdk";
import {
	type AnthropicClientLike,
	isAnthropic,
	meterAnthropic,
} from "./anthropic";
import { isOpenAI, meterOpenAI, type OpenAIClientLike } from "./openai";
import {
	isTanStackAI,
	meterTanStackAI,
	type TanStackTextAdapterLike,
} from "./tanstack";
import { meteredClients, type StartUsage, startUsage } from "./usage";
import { isMethod } from "./validation";

export type { LanguageModelLike, LanguageModelUsage } from "./ai-sdk";
export type { AnthropicClientLike } from "./anthropic";
export type { Fetch, FetchClient } from "./fetch-client";
export type { OpenAIClientLike } from "./openai";
export type { TanStackTextAdapterLike } from "./tanstack";

/** Every model or client `LLMStrategy` wraps. */
export type LLMModel =
	| LanguageModelLike
	| OpenAIClientLike
	| AnthropicClientLike
	| TanStackTextAdapterLike;

const meterFor = <Model extends LLMModel>(
	model: Model,
): ((start: StartUsage, context: StrategyContext) => Model) => {
	if (Object(model) === model) {
		if (
			meteredClients.has(model) ||
			("fetch" in model &&
				isMethod(model.fetch) &&
				meteredClients.has(model.fetch)) ||
			("doGenerate" in model && meteredClients.has(model.doGenerate)) ||
			("doStream" in model && meteredClients.has(model.doStream)) ||
			("chatStream" in model && meteredClients.has(model.chatStream)) ||
			("structuredOutput" in model &&
				meteredClients.has(model.structuredOutput)) ||
			("structuredOutputStream" in model &&
				model.structuredOutputStream &&
				meteredClients.has(model.structuredOutputStream))
		) {
			throw new TypeError(
				"LLMStrategy cannot wrap a metered client. Use the original model or SDK client.",
			);
		}
		if (isOpenAI(model))
			return (start, context) => meterOpenAI(model, start, context);
		if (isAnthropic(model)) return (start) => meterAnthropic(model, start);
		if (isTanStackAI(model)) return (start) => meterTanStackAI(model, start);
		if (isLanguageModel(model))
			return (start) => meterLanguageModel(model, start);
	}
	throw new TypeError(
		"LLMStrategy cannot meter this model. Pass an AI SDK model, an OpenAI or Anthropic SDK client, or a TanStack AI text adapter.",
	);
};

/** Wraps an AI SDK model, an OpenAI or Anthropic SDK client, or a TanStack AI text adapter, and sends the token usage of every model call. */
export class LLMStrategy<
	Model extends LLMModel,
> implements IngestionStrategy<Model> {
	readonly name = "llm";
	readonly #meter: (start: StartUsage, context: StrategyContext) => Model;

	constructor(model: Model) {
		this.#meter = meterFor(model);
	}

	client(context: StrategyContext): Model {
		const wrapped = this.#meter(startUsage(context, this.name), context);
		meteredClients.add(wrapped);
		return wrapped;
	}
}
