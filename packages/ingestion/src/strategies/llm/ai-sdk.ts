import type { LLMModel } from "./index";
import { observeStream } from "./observe-stream";
import type { StartUsage, TokenUsage, UsageCall } from "./usage";
import { overrideMethods } from "./usage";
import { isMethod, isModelLabel, isRecord, isTokenCount } from "./validation";

type InputTokens =
	| number
	| {
			total?: number | undefined;
			noCache?: number | undefined;
			cacheRead?: number | undefined;
			cacheWrite?: number | undefined;
	  }
	| undefined;
type OutputTokens =
	| number
	| {
			total?: number | undefined;
			text?: number | undefined;
			reasoning?: number | undefined;
	  }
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
	"doGenerate" in model &&
	isMethod(model.doGenerate) &&
	isMethod(model.doStream) &&
	isModelLabel(model.provider) &&
	isModelLabel(model.modelId);

const completeSum = (...parts: (number | undefined)[]) =>
	parts.every(isTokenCount)
		? parts.reduce((sum, value) => sum + value, 0)
		: undefined;

function tokenUsage(usage: Partial<LanguageModelUsage>): TokenUsage {
	const input = usage.inputTokens;
	const output = usage.outputTokens;
	return {
		inputTokens: isRecord(input)
			? (input.total ??
				completeSum(input.noCache, input.cacheRead, input.cacheWrite))
			: input,
		outputTokens: isRecord(output)
			? (output.total ?? completeSum(output.text, output.reasoning))
			: output,
		totalTokens: usage.totalTokens,
		cachedInputTokens:
			usage.cachedInputTokens ??
			(isRecord(input) ? input.cacheRead : undefined),
		reasoningTokens:
			usage.reasoningTokens ??
			(isRecord(output) ? output.reasoning : undefined),
	};
}

export const meterLanguageModel = <Model extends LanguageModelLike>(
	model: Model,
	start: StartUsage,
): Model => {
	const identity = { vendor: model.provider, model: model.modelId };
	const record = (call: UsageCall, cause: unknown) => {
		try {
			if (!isRecord(cause) || !("usage" in cause)) return;
			const usage = cause.usage;
			if (isRecord(usage)) call.send(identity, tokenUsage(usage));
		} catch {
			call.missing();
		}
	};
	const doGenerate = async (options: never) => {
		const call = start();
		try {
			const result = await model.doGenerate(options);
			record(call, result);
			call.missing();
			return result;
		} catch (error) {
			record(call, error);
			throw error;
		} finally {
			call.finish();
		}
	};
	const doStream = async (options: never) => {
		const call = start();
		try {
			const result = await model.doStream(options);
			const stream = observeStream(
				result.stream,
				(chunk) => {
					if (chunk.type === "finish" || chunk.type === "error")
						record(call, chunk);
					if (chunk.type === "error" && "error" in chunk)
						record(call, chunk.error);
				},
				(error) => {
					try {
						if (error !== undefined) record(call, error);
						call.missing();
					} finally {
						call.finish();
					}
				},
			);
			return overrideMethods(result, new Map([["stream", stream]]));
		} catch (error) {
			try {
				record(call, error);
			} finally {
				call.finish();
			}
			throw error;
		}
	};
	return overrideMethods(
		model,
		new Map<string, object>([
			["doGenerate", doGenerate],
			["doStream", doStream],
		]),
	);
};
