import { parseJson } from "../../json";
import type { JsonValue } from "../../types";
import type { LLMModel } from "./index";
import type { SendUsage, TokenUsage } from "./usage";
import { overrideMethods, tokensAt } from "./usage";

/** A TanStack AI text adapter, such as `openaiText("gpt-4.1-nano")`. */
export interface TanStackTextAdapterLike {
	readonly kind: "text";
	readonly name: string;
	readonly provider?: string | undefined;
	readonly model: string;
	chatStream(options: never): AsyncIterable<{ type: string }>;
	structuredOutput(options: never): PromiseLike<object>;
	structuredOutputStream?(options: never): AsyncIterable<{ type: string }>;
}

export const isTanStackAI = (
	model: LLMModel,
): model is TanStackTextAdapterLike => "chatStream" in model;

const sumOf = (entries: readonly JsonValue[], key: string) => {
	const counts = entries.flatMap((entry) => tokensAt(entry, key) ?? []);
	return counts.length === 0
		? undefined
		: counts.reduce((sum, count) => sum + count, 0);
};

const tanStackUsage = (encoded: string): TokenUsage | undefined => {
	const json = parseJson(encoded);
	const prompt = tokensAt(json, "usage.promptTokens");
	if (prompt !== undefined) {
		return {
			inputTokens: prompt,
			outputTokens: tokensAt(json, "usage.completionTokens") ?? 0,
			totalTokens: tokensAt(json, "usage.totalTokens"),
			cachedInputTokens: tokensAt(
				json,
				"usage.promptTokensDetails.cachedTokens",
			),
			reasoningTokens: tokensAt(
				json,
				"usage.completionTokensDetails.reasoningTokens",
			),
		};
	}
	const entries =
		json instanceof Object && !Array.isArray(json) && Array.isArray(json.usage)
			? json.usage
			: [];
	const input = sumOf(entries, "inputTokens");
	if (input === undefined) return undefined;
	return {
		inputTokens: input,
		outputTokens: sumOf(entries, "outputTokens") ?? 0,
		totalTokens: sumOf(entries, "totalTokens"),
		cachedInputTokens: sumOf(entries, "cachedInputTokens"),
		reasoningTokens: sumOf(entries, "reasoningTokens"),
	};
};

export const meterTanStackAI = <Adapter extends TanStackTextAdapterLike>(
	adapter: Adapter,
	send: SendUsage,
): Adapter => {
	const identity = {
		vendor: adapter.provider ?? adapter.name,
		model: adapter.model,
	};
	const sendEncoded = (encoded: string | undefined) =>
		send(identity, encoded === undefined ? undefined : tanStackUsage(encoded));
	const meter = async function* <Chunk extends { type: string }>(
		chunks: AsyncIterable<Chunk>,
	) {
		try {
			for await (const chunk of chunks) {
				if (chunk.type === "RUN_FINISHED" || chunk.type === "RUN_ERROR") {
					sendEncoded(JSON.stringify(chunk));
				}
				yield chunk;
			}
		} catch (error) {
			sendEncoded(JSON.stringify(error));
			throw error;
		}
	};
	const methods = new Map<PropertyKey, object>([
		["chatStream", (options: never) => meter(adapter.chatStream(options))],
		[
			"structuredOutput",
			async (options: never) => {
				try {
					const result = await adapter.structuredOutput(options);
					sendEncoded(JSON.stringify(result));
					return result;
				} catch (error) {
					sendEncoded(JSON.stringify(error));
					throw error;
				}
			},
		],
	]);
	const { structuredOutputStream } = adapter;
	if (structuredOutputStream) {
		methods.set("structuredOutputStream", (options: never) =>
			meter(structuredOutputStream.call(adapter, options)),
		);
	}
	return overrideMethods(adapter, methods);
};
