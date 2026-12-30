import { randomUUID } from "node:crypto";

import { IngestionError } from "../../errors";
import { numberOf, valueAt } from "../../json";
import { meterEvent } from "../../series";
import type {
	JsonValue,
	StrategyContext,
	MeterEvent,
	SendOutcome,
} from "../../types";
import { isMethod, isTokenCount } from "./validation";

export interface TokenUsage {
	inputTokens?: number | undefined;
	outputTokens?: number | undefined;
	totalTokens?: number | undefined;
	cachedInputTokens?: number | undefined;
	reasoningTokens?: number | undefined;
}

export interface ModelIdentity {
	vendor: string;
	model: string;
}

export interface UsageCall {
	send(identity: ModelIdentity, usage: TokenUsage | undefined): boolean;
	deliver(
		event: MeterEvent,
		onSettled?: (outcome: SendOutcome) => Promise<void>,
	): boolean;
	missing(): void;
	finish(): void;
}

export type StartUsage = () => UsageCall;

export function tokenTotal(usage: TokenUsage): number | undefined {
	const {
		inputTokens: input,
		outputTokens: output,
		totalTokens: total,
		cachedInputTokens: cached,
		reasoningTokens: reasoning,
	} = usage;
	if (
		[input, output, total, cached, reasoning].some(
			(value) => value !== undefined && !isTokenCount(value),
		)
	)
		return;
	const sum =
		input !== undefined && output !== undefined ? input + output : undefined;
	const count = total ?? sum;
	if (!isTokenCount(count) || (sum !== undefined && count !== sum)) return;
	if (
		(input ?? cached ?? 0) + (output ?? reasoning ?? 0) > count ||
		(input !== undefined && (cached ?? 0) > input) ||
		(output !== undefined && (reasoning ?? 0) > output)
	)
		return;
	return count;
}

export function usageEvent(
	context: StrategyContext,
	strategy: string,
	identity: ModelIdentity,
	usage: TokenUsage,
	key: string,
) {
	const count = tokenTotal(usage);
	if (count === undefined) return;
	const {
		inputTokens: input,
		outputTokens: output,
		cachedInputTokens: cached,
		reasoningTokens: reasoning,
	} = usage;
	const properties: MeterEvent["properties"] = { total_tokens: count };
	if (input !== undefined) properties.input_tokens = input;
	if (output !== undefined) properties.output_tokens = output;
	if (input !== undefined || cached !== undefined)
		properties.cached_input_tokens = cached ?? 0;
	if (output !== undefined || reasoning !== undefined)
		properties.reasoning_tokens = reasoning ?? 0;
	return meterEvent(
		context,
		strategy,
		{ ...properties, vendor: identity.vendor, model: identity.model },
		key,
		Date.now(),
	);
}

export const startUsage =
	(context: StrategyContext, strategy: string): StartUsage =>
	() => {
		const { runtime } = context;
		if (runtime.isClosing?.()) throw new Error("Ingestion is closed");
		const operation = runtime.beginOperation?.();
		let settled = false;
		const missing = () => {
			if (settled) return;
			settled = true;
			runtime.report(
				new IngestionError(
					"INVALID_READING",
					"The model call ended without complete, valid token usage.",
				),
			);
		};
		const deliver: UsageCall["deliver"] = (event, onSettled) => {
			if (settled) return false;
			settled = true;
			if (!operation) {
				void runtime.send(event).then(onSettled);
				return true;
			}
			try {
				return operation.send(event, onSettled);
			} finally {
				operation.finish();
			}
		};
		return {
			deliver,
			send(identity, usage) {
				if (settled || !usage) return false;
				const event = usageEvent(
					context,
					strategy,
					identity,
					usage,
					randomUUID(),
				);
				if (event) return deliver(event);
				missing();
				return false;
			},
			missing,
			finish() {
				settled = true;
				operation?.finish();
			},
		};
	};

export const tokensAt = (json: JsonValue | undefined, path: string) =>
	numberOf(valueAt(json, path));

export const meteredClients = new WeakSet<object>();

export function overrideMethods<Target extends object>(
	target: Target,
	methods: ReadonlyMap<PropertyKey, object>,
): Target {
	const descriptors = Object.getOwnPropertyDescriptors(target);
	for (const key of Reflect.ownKeys(descriptors)) {
		const descriptor = Object.getOwnPropertyDescriptor(descriptors, key)?.value;
		if (descriptor) descriptor.configurable = true;
	}
	for (const method of methods.values()) {
		if (isMethod(method)) meteredClients.add(method);
	}
	const facade: Target = Object.create(
		Object.getPrototypeOf(target),
		descriptors,
	);
	return new Proxy(facade, {
		get: (_, property) => {
			const method = methods.get(property);
			if (method) return method;
			// SAFETY: every property without an override is read from the wrapped object unchanged.
			const value = target[property as keyof Target];
			return isMethod(value) ? value.bind(target) : value;
		},
		set: (_, property, value) => Reflect.set(target, property, value),
	});
}
