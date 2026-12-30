import { parseJson, textOf, valueAt } from "../../json";
import type { JsonValue, StrategyContext } from "../../types";
import { backgroundResponses } from "./background";
import type { FetchClient, MeteredRequest } from "./fetch-client";
import { meterFetchClient } from "./fetch-client";
import type { LLMModel } from "./index";
import type { StartUsage, TokenUsage } from "./usage";
import { tokensAt } from "./usage";
import { isMethod, isRecord } from "./validation";

/** The OpenAI SDK client, from `new OpenAI()`. */
export interface OpenAIClientLike extends FetchClient {
	readonly chat: object;
	readonly responses: object;
}

export const isOpenAI = (model: LLMModel): model is OpenAIClientLike =>
	"responses" in model &&
	isRecord(model.responses) &&
	isRecord(model.chat) &&
	isMethod(model.withOptions);

const GENERATION_PATH = /\/(chat\/completions|responses)$/;

const openAIUsage = (body: JsonValue | undefined): TokenUsage | undefined => {
	const chat = tokensAt(body, "usage.prompt_tokens");
	if (chat !== undefined) {
		return {
			inputTokens: chat,
			outputTokens: tokensAt(body, "usage.completion_tokens"),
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
		outputTokens: tokensAt(body, "usage.output_tokens"),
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
	start: StartUsage,
	context: StrategyContext,
): Client => {
	const observe = backgroundResponses(context);
	return meterFetchClient(
		client,
		start,
		(method, path, init, call, origin): MeteredRequest | undefined => {
			const kind =
				method === "POST" ? GENERATION_PATH.exec(path)?.[1] : undefined;
			const lookup =
				method === "GET"
					? /\/responses\/([^/]+)$/.exec(path)?.[1]
					: method === "POST"
						? /\/responses\/([^/]+)\/cancel$/.exec(path)?.[1]
						: undefined;
			if (!kind && !lookup) return;
			const requestBody = parseJson(
				init?.body === undefined ? "" : String(init.body),
			);
			const requestedModel = textOf(valueAt(requestBody, "model"));
			let background =
				!!lookup ||
				(kind === "responses" && valueAt(requestBody, "background") === true);
			let registered: string | undefined;
			let finished = false;
			return {
				init:
					kind === "chat/completions"
						? withStreamUsage(requestBody, init)
						: init,
				read(data) {
					if (finished) return;
					const payload = parseJson(data);
					const nested = valueAt(payload, "response");
					const body = isRecord(nested) ? nested : payload;
					const model = textOf(valueAt(body, "model")) ?? requestedModel;
					const id = textOf(valueAt(body, "id"));
					const status = valueAt(body, "status");
					const waiting = status === "queued" || status === "in_progress";
					const usage = openAIUsage(body);
					if (
						kind === "responses" &&
						(status === "queued" || valueAt(body, "background") === true)
					)
						background = true;
					if (background) {
						if (
							!id ||
							(lookup && id !== lookup) ||
							(registered && id !== registered)
						)
							return;
						if (waiting && registered) return;
						const cancelled = status === "cancelled" || status === "failed";
						if (
							!waiting &&
							!cancelled &&
							!usage &&
							status !== "completed" &&
							status !== "incomplete"
						)
							return;
						registered = id;
						finished = !waiting;
						const headers = new Headers(init?.headers);
						const account = JSON.stringify([
							origin,
							path.slice(0, path.lastIndexOf("/responses")),
							headers.get("openai-organization"),
							headers.get("openai-project"),
						]);
						return observe(call, {
							id,
							account,
							create: !lookup,
							model,
							usage,
							waiting,
							cancelled,
						});
					}
					if (waiting || !model || !usage) return;
					finished = true;
					call.send({ vendor: "openai", model }, usage);
				},
				end() {
					if (!lookup && !registered && !finished) call.missing();
				},
			};
		},
	);
};
