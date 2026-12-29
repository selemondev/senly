import type { LLMModel } from "./index";
import type { SendUsage, TokenUsage } from "./usage";
import { overrideMethods } from "./usage";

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

export const isLanguageModel = (model: LLMModel): model is LanguageModelLike =>
	"doGenerate" in model && "doStream" in model;

const countOf = (tokens: InputTokens | OutputTokens) =>
	tokens instanceof Object ? (tokens.total ?? 0) : (tokens ?? 0);

const tokenUsage = (
	usage: LanguageModelUsage | undefined,
): TokenUsage | undefined =>
	usage && {
		inputTokens: countOf(usage.inputTokens),
		outputTokens: countOf(usage.outputTokens),
		totalTokens: usage.totalTokens,
		cachedInputTokens:
			usage.cachedInputTokens ??
			(usage.inputTokens instanceof Object
				? usage.inputTokens.cacheRead
				: undefined),
		reasoningTokens:
			usage.reasoningTokens ??
			(usage.outputTokens instanceof Object
				? usage.outputTokens.reasoning
				: undefined),
	};

export const meterLanguageModel = <Model extends LanguageModelLike>(
	model: Model,
	send: SendUsage,
): Model => {
	const identity = { vendor: model.provider, model: model.modelId };
	return overrideMethods(
		model,
		new Map<PropertyKey, object>([
			[
				"doGenerate",
				async (options: never) => {
					const result = await model.doGenerate(options);
					send(identity, tokenUsage(result.usage));
					return result;
				},
			],
			[
				"doStream",
				async (options: never) => {
					const { stream, ...rest } = await model.doStream(options);
					return {
						...rest,
						stream: stream.pipeThrough(
							new TransformStream({
								transform: (chunk, controller) => {
									if (chunk.type === "finish")
										send(identity, tokenUsage(chunk.usage));
									controller.enqueue(chunk);
								},
							}),
						),
					};
				},
			],
		]),
	);
};
