import { randomUUID } from "node:crypto";

import { numberOf, valueAt } from "../../json";
import { meterEvent } from "../../series";
import type { JsonValue, StrategyContext } from "../../types";

export interface TokenUsage {
	inputTokens: number;
	outputTokens: number;
	totalTokens?: number | undefined;
	cachedInputTokens?: number | undefined;
	reasoningTokens?: number | undefined;
}

export interface ModelIdentity {
	vendor: string;
	model: string;
}

export type SendUsage = (
	identity: ModelIdentity,
	usage: TokenUsage | undefined,
) => void;

export const sendUsage =
	(context: StrategyContext, strategy: string): SendUsage =>
	(identity, usage) => {
		if (!usage) return;
		void context.runtime.send(
			meterEvent(
				context,
				strategy,
				{
					input_tokens: usage.inputTokens,
					output_tokens: usage.outputTokens,
					total_tokens:
						usage.totalTokens ?? usage.inputTokens + usage.outputTokens,
					cached_input_tokens: usage.cachedInputTokens ?? 0,
					reasoning_tokens: usage.reasoningTokens ?? 0,
					vendor: identity.vendor,
					model: identity.model,
				},
				randomUUID(),
				Date.now(),
			),
		);
	};

export const tokensAt = (json: JsonValue | undefined, path: string) =>
	numberOf(valueAt(json, path));

export const overrideMethods = <Target extends object>(
	target: Target,
	methods: ReadonlyMap<PropertyKey, object>,
): Target =>
	new Proxy(target, {
		get: (object, property) => {
			const method = methods.get(property);
			if (method) return method;
			// SAFETY: every property without an override is read from the wrapped object unchanged.
			const value = object[property as keyof Target];
			return value instanceof Function ? value.bind(object) : value;
		},
	});
