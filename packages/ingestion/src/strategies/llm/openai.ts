import { parseJson, textOf, valueAt } from "../../json";
import type { JsonValue } from "../../types";
import type { FetchClient, MeteredRequest } from "./fetch-client";
import { meterFetchClient } from "./fetch-client";
import type { LLMModel } from "./index";
import type { SendUsage, TokenUsage } from "./usage";
import { tokensAt } from "./usage";

/** The OpenAI SDK client, from `new OpenAI()`. */
export interface OpenAIClientLike extends FetchClient {
	readonly chat: object;
	readonly responses: object;
}

export const isOpenAI = (model: LLMModel): model is OpenAIClientLike =>
	"responses" in model && "chat" in model && "withOptions" in model;

const GENERATION_PATH = /\/(chat\/completions|responses)$/;

const openAIUsage = (body: JsonValue | undefined): TokenUsage | undefined => {
	const chat = tokensAt(body, "usage.prompt_tokens");
	if (chat !== undefined) {
		return {
			inputTokens: chat,
			outputTokens: tokensAt(body, "usage.completion_tokens") ?? 0,
			totalTokens: tokensAt(body, "usage.total_tokens"),
			cachedInputTokens: tokensAt(
				body,
				"usage.prompt_tokens_details.cached_tokens",
			),
			reasoningTokens: tokensAt(
				body,
				"usage.completion_tokens_details.reasoning_tokens",
			),
		};
	}
	const input = tokensAt(body, "usage.input_tokens");
	if (input === undefined) return undefined;
	return {
		inputTokens: input,
		outputTokens: tokensAt(body, "usage.output_tokens") ?? 0,
		totalTokens: tokensAt(body, "usage.total_tokens"),
		cachedInputTokens: tokensAt(
			body,
			"usage.input_tokens_details.cached_tokens",
		),
		reasoningTokens: tokensAt(
			body,
			"usage.output_tokens_details.reasoning_tokens",
		),
	};
};

const withStreamUsage = (
	requestBody: JsonValue | undefined,
	init: RequestInit | undefined,
) => {
	if (
		!init ||
		!(requestBody instanceof Object) ||
		Array.isArray(requestBody) ||
		requestBody.stream !== true
	) {
		return init;
	}
	const current = requestBody.stream_options;
	const streamOptions: Record<string, JsonValue> = {};
	if (current instanceof Object && !Array.isArray(current)) {
		Object.assign(streamOptions, current);
	}
	streamOptions.include_usage = true;
	return {
		...init,
		body: JSON.stringify({ ...requestBody, stream_options: streamOptions }),
	};
};

export const meterOpenAI = <Client extends OpenAIClientLike>(
	client: Client,
	send: SendUsage,
): Client =>
	meterFetchClient(client, (path, init): MeteredRequest | undefined => {
		const kind = GENERATION_PATH.exec(path)?.[1];
		if (!kind) return undefined;
		const requestBody = parseJson(
			init?.body === undefined ? "" : String(init.body),
		);
		const requestedModel = textOf(valueAt(requestBody, "model"));
		return {
			init:
				kind === "chat/completions" ? withStreamUsage(requestBody, init) : init,
			read: (data) => {
				const payload = parseJson(data);
				const nested = valueAt(payload, "response");
				const body = nested instanceof Object ? nested : payload;
				const model = textOf(valueAt(body, "model")) ?? requestedModel;
				if (model) send({ vendor: "openai", model }, openAIUsage(body));
			},
		};
	});
