import { randomUUID } from "node:crypto";

import { meterEvent } from "../series";
import type { IngestionStrategy, StrategyContext } from "../types";

type InputTokens =
	| number
	| { total?: number | undefined; cacheRead?: number | undefined }
	| undefined;
type OutputTokens =
	| number
	| { total?: number | undefined; reasoning?: number | undefined }
	| undefined;

/** Token usage as AI SDK language models report it, in specification v2, v3 and v4. */
export interface LanguageModelUsage {
	inputTokens: InputTokens;
	outputTokens: OutputTokens;
	totalTokens?: number | undefined;
	cachedInputTokens?: number | undefined;
	reasoningTokens?: number | undefined;
}

/** The part of an AI SDK language model `LLMStrategy` wraps, such as `openai("gpt-4.1-nano")`. */
export interface LanguageModelLike {
	readonly provider: string;
	readonly modelId: string;
	doGenerate(options: never): PromiseLike<{ usage: LanguageModelUsage }>;
	doStream(options: never): PromiseLike<{
		stream: ReadableStream<{ type: string; usage?: LanguageModelUsage }>;
	}>;
}

const countOf = (tokens: InputTokens | OutputTokens) =>
	tokens instanceof Object ? (tokens.total ?? 0) : (tokens ?? 0);

const tokenProperties = (usage: LanguageModelUsage) => {
	const input = countOf(usage.inputTokens);
	const output = countOf(usage.outputTokens);
	return {
		input_tokens: input,
		output_tokens: output,
		total_tokens: usage.totalTokens ?? input + output,
		cached_input_tokens:
			usage.cachedInputTokens ??
			(usage.inputTokens instanceof Object ? usage.inputTokens.cacheRead : 0) ??
			0,
		reasoning_tokens:
			usage.reasoningTokens ??
			(usage.outputTokens instanceof Object
				? usage.outputTokens.reasoning
				: 0) ??
			0,
	};
};

/** Wraps an AI SDK language model and sends the token usage of every `generateText` and `streamText` call. */
export class LLMStrategy<
	Model extends LanguageModelLike,
> implements IngestionStrategy<Model> {
	readonly name = "llm";
	readonly #model: Model;

	constructor(model: Model) {
		this.#model = model;
	}

	client(context: StrategyContext): Model {
		const model = this.#model;
		const send = (usage: LanguageModelUsage | undefined) => {
			if (!usage) return;
			void context.runtime.send(
				meterEvent(
					context,
					this.name,
					{
						...tokenProperties(usage),
						vendor: model.provider,
						model: model.modelId,
					},
					randomUUID(),
					Date.now(),
				),
			);
		};
		const doGenerate = async (options: never) => {
			const result = await model.doGenerate(options);
			send(result.usage);
			return result;
		};
		const doStream = async (options: never) => {
			const { stream, ...rest } = await model.doStream(options);
			return {
				...rest,
				stream: stream.pipeThrough(
					new TransformStream({
						transform: (chunk, controller) => {
							if (chunk.type === "finish") send(chunk.usage);
							controller.enqueue(chunk);
						},
					}),
				),
			};
		};
		return new Proxy(model, {
			get: (target, property) => {
				if (property === "doGenerate") return doGenerate;
				if (property === "doStream") return doStream;
				// SAFETY: any other property is read from the wrapped model unchanged; a missing one reads as undefined.
				return target[property as keyof Model];
			},
		});
	}
}
