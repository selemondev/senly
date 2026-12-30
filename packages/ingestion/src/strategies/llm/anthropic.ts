import { parseJson, textOf, valueAt } from "../../json";
import type { JsonValue } from "../../types";
import type { FetchClient } from "./fetch-client";
import { meterFetchClient } from "./fetch-client";
import type { LLMModel } from "./index";
import type { StartUsage, TokenUsage } from "./usage";
import { tokensAt } from "./usage";
import { isMethod, isRecord, isTokenCount } from "./validation";

/** The Anthropic SDK client, from `new Anthropic()`. */
export interface AnthropicClientLike extends FetchClient {
	readonly messages: object;
}

export const isAnthropic = (model: LLMModel): model is AnthropicClientLike =>
	"messages" in model &&
	isRecord(model.messages) &&
	isMethod(model.withOptions);

type MessageUsage = {
	input: number | undefined;
	output: number | undefined;
	cacheRead: number;
	cacheWrite: number;
};

const usageAt = (
	json: JsonValue | undefined,
	path: string,
	base?: MessageUsage,
): MessageUsage => ({
	input: tokensAt(json, `${path}.input_tokens`) ?? base?.input,
	output: tokensAt(json, `${path}.output_tokens`) ?? base?.output,
	cacheRead:
		tokensAt(json, `${path}.cache_read_input_tokens`) ?? base?.cacheRead ?? 0,
	cacheWrite:
		tokensAt(json, `${path}.cache_creation_input_tokens`) ??
		base?.cacheWrite ??
		0,
});

const tokenUsage = (usage: MessageUsage): TokenUsage => ({
	inputTokens:
		!isTokenCount(usage.input) ||
		!isTokenCount(usage.cacheRead) ||
		!isTokenCount(usage.cacheWrite)
			? undefined
			: usage.input + usage.cacheRead + usage.cacheWrite,
	outputTokens: usage.output,
	cachedInputTokens: usage.cacheRead,
});

export const meterAnthropic = <Client extends AnthropicClientLike>(
	client: Client,
	start: StartUsage,
): Client =>
	meterFetchClient(client, start, (method, path, init, call) => {
		if (method !== "POST" || !path.endsWith("/messages")) return undefined;
		let model: string | undefined;
		let usage: MessageUsage | undefined;
		let terminal = false;
		const emit = () => {
			if (model && usage)
				call.send({ vendor: "anthropic", model }, tokenUsage(usage));
		};
		return {
			init,
			read: (data) => {
				const payload = parseJson(data);
				const type = textOf(valueAt(payload, "type"));
				if (type === "message") {
					const name = textOf(valueAt(payload, "model"));
					if (name)
						call.send(
							{ vendor: "anthropic", model: name },
							tokenUsage(usageAt(payload, "usage")),
						);
				} else if (type === "message_start") {
					model = textOf(valueAt(payload, "message.model"));
					usage = usageAt(payload, "message.usage");
				} else if (type === "message_delta" && usage) {
					usage = usageAt(payload, "usage", usage);
					terminal = !!textOf(valueAt(payload, "delta.stop_reason"));
				} else if (type === "message_stop") {
					emit();
				}
			},
			end() {
				if (terminal) emit();
				call.missing();
			},
		};
	});
