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
import { sendUsage } from "./usage";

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

const isSupported = (model: LLMModel) => {
	// Untyped callers can pass a model ID string or null, which `in` rejects with an unhelpful error.
	const candidate: LLMModel = Object(model);
	return (
		isOpenAI(candidate) ||
		isAnthropic(candidate) ||
		isTanStackAI(candidate) ||
		isLanguageModel(candidate)
	);
};

/** Wraps an AI SDK model, an OpenAI or Anthropic SDK client, or a TanStack AI text adapter, and sends the token usage of every model call. */
export class LLMStrategy<
	Model extends LLMModel,
> implements IngestionStrategy<Model> {
	readonly name = "llm";
	readonly #model: Model;

	constructor(model: Model) {
		if (!isSupported(model)) {
			throw new TypeError(
				"LLMStrategy cannot meter this model. Pass an AI SDK model, an OpenAI or Anthropic SDK client, or a TanStack AI text adapter.",
			);
		}
		this.#model = model;
	}

	client(context: StrategyContext): Model {
		const model: LLMModel = this.#model;
		const send = sendUsage(context, this.name);
		const wrapped = isOpenAI(model)
			? meterOpenAI(model, send)
			: isAnthropic(model)
				? meterAnthropic(model, send)
				: isTanStackAI(model)
					? meterTanStackAI(model, send)
					: meterLanguageModel(model, send);
		// SAFETY: each wrapper returns a copy or proxy of the model it received.
		return wrapped as Model;
	}
}
