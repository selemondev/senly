import { createHash } from "node:crypto";

import { isString, validTime } from "../../checkpoint";
import { IngestionError, InvalidCheckpointError } from "../../errors";
import type {
	IngestionRuntime,
	JsonValue,
	MeterEvent,
	StrategyContext,
} from "../../types";
import { updateResponse } from "./response-store";
import {
	tokenTotal,
	usageEvent,
	type TokenUsage,
	type UsageCall,
} from "./usage";
import { isRecord, isTokenCount } from "./validation";

type Pending = { state: "pending"; owner: string; model?: string };
type Ready = {
	state: "ready";
	owner: string;
	at: number;
	properties: MeterEvent["properties"];
};
type RecordState = Pending | Ready | { state: "done" };
const done = JSON.stringify({ state: "done" });

function decode(value: JsonValue | undefined): RecordState | undefined {
	if (value === undefined) return;
	if (isRecord(value) && !Array.isArray(value)) {
		if (value.state === "done") return { state: "done" };
		const { owner, model, properties, at } = value;
		if (isString(owner)) {
			if (value.state === "pending" && (model === undefined || isString(model)))
				return { state: "pending", owner, model };
			if (
				value.state === "ready" &&
				isTokenCount(at) &&
				validTime(at) &&
				isRecord(properties) &&
				!Array.isArray(properties) &&
				properties.vendor === "openai" &&
				isString(properties.model) &&
				isTokenCount(properties.total_tokens) &&
				isTokenCount(properties.input_tokens) &&
				(properties.output_tokens === undefined ||
					isTokenCount(properties.output_tokens)) &&
				(properties.cached_input_tokens === undefined ||
					isTokenCount(properties.cached_input_tokens)) &&
				(properties.reasoning_tokens === undefined ||
					isTokenCount(properties.reasoning_tokens)) &&
				tokenTotal({
					totalTokens: properties.total_tokens,
					inputTokens: properties.input_tokens,
					outputTokens: properties.output_tokens,
					cachedInputTokens: properties.cached_input_tokens,
					reasoningTokens: properties.reasoning_tokens,
				}) !== undefined
			)
				return { state: "ready", owner, properties, at };
		}
	}
	throw new InvalidCheckpointError("Invalid OpenAI response checkpoint");
}

interface Activity {
	pending: Set<string>;
	sending: Set<string>;
	unsaved: Map<string, Pending>;
}
const active = new WeakMap<IngestionRuntime, Activity>();

function activity(runtime: IngestionRuntime): Activity {
	const existing = active.get(runtime);
	if (existing) return existing;
	const pending = new Set<string>();
	const sending = new Set<string>();
	const unsaved = new Map<string, Pending>();
	active.set(runtime, { pending, sending, unsaved });
	runtime.onClose?.(() => {
		const count = pending.size + unsaved.size;
		if (count)
			runtime.report(
				new IngestionError(
					"INVALID_READING",
					`Usage was still pending for ${count} unsaved OpenAI background responses at shutdown. Use a shared checkpoint store or retrieve the final responses before closing ingestion.`,
				),
			);
		pending.clear();
		sending.clear();
		unsaved.clear();
	});
	return { pending, sending, unsaved };
}

interface Observation {
	id: string;
	account: string;
	create: boolean;
	waiting: boolean;
	model?: string;
	usage?: TokenUsage;
	cancelled: boolean;
}

export function backgroundResponses(context: StrategyContext) {
	const { runtime } = context;
	const { pending, sending, unsaved } = activity(runtime);
	const owner = JSON.stringify([
		context.eventName,
		context.externalCustomerId,
		context.device,
	]);
	const report = (cause: unknown, registration = false) =>
		runtime.report(
			new IngestionError(
				cause instanceof InvalidCheckpointError
					? "CHECKPOINT_CONFLICT"
					: "STORE_FAILED",
				registration
					? "OpenAI background ownership could not be saved. Restore the store and retrieve the response on this worker before shutdown."
					: "Could not save or load OpenAI background usage. Check the store and retry the response lookup.",
				{ cause },
			),
		);
	return async (call: UsageCall, observation: Observation) => {
		const { account, id, create, waiting, usage, cancelled } = observation;
		const digest = createHash("sha256")
			.update(JSON.stringify([account, id]))
			.digest("hex");
		const key = "senly:ingestion:openai:" + digest;
		const eventKey = "openai_" + digest;
		if (sending.has(key) || (waiting && !create && !unsaved.has(key))) return;
		const registration: Pending = {
			state: "pending",
			owner,
			model: observation.model,
		};
		try {
			const record = await updateResponse<
				Ready | "waiting" | "missing" | "cancelled" | undefined
			>(runtime.store, key, (value) => {
				const current = decode(value) ?? unsaved.get(key);
				if (
					current?.state === "done" ||
					(current ? current.owner !== owner : !create)
				)
					return { result: undefined };
				if (current?.state === "ready") return { result: current };
				const savePending =
					value === undefined
						? JSON.stringify(current ?? registration)
						: undefined;
				if (waiting) return { result: "waiting", value: savePending };
				const model = observation.model ?? current?.model;
				const event =
					model &&
					usage &&
					usageEvent(
						context,
						"llm",
						{ vendor: "openai", model },
						usage,
						eventKey,
					);
				if (!event) {
					if (cancelled && !usage) return { result: "cancelled", value: done };
					return { result: "missing", value: savePending };
				}
				const ready: Ready = {
					state: "ready",
					owner,
					properties: event.properties,
					at: event.timestamp.getTime(),
				};
				return { value: JSON.stringify(ready), result: ready };
			});
			if (!record) return;
			unsaved.delete(key);
			if (record === "waiting") {
				if (runtime.forgetTransient) pending.add(key);
				return;
			}
			pending.delete(key);
			if (record === "cancelled") runtime.forgetTransient?.(key);
			if (record === "missing" || record === "cancelled") return call.missing();
			if (sending.has(key)) return;
			sending.add(key);
			const accepted = call.deliver(
				{
					event_name: context.eventName,
					external_customer_id: context.externalCustomerId,
					idempotency_key: eventKey,
					properties: record.properties,
					timestamp: new Date(record.at),
				},
				async (outcome) => {
					try {
						if (outcome !== "recorded") return;
						await updateResponse(runtime.store, key, (value) => {
							const current = decode(value);
							if (current?.state === "done") return { result: undefined };
							if (
								current?.state !== "ready" ||
								current.owner !== owner ||
								current.at !== record.at
							)
								throw new InvalidCheckpointError(
									"Mismatched OpenAI response acknowledgment",
								);
							return { value: done, result: undefined };
						});
						runtime.forgetTransient?.(key);
					} catch (error) {
						report(error);
					} finally {
						sending.delete(key);
					}
				},
			);
			if (!accepted) sending.delete(key);
		} catch (error) {
			if (
				create &&
				!(error instanceof InvalidCheckpointError) &&
				!unsaved.has(key)
			)
				unsaved.set(key, registration);
			report(error, create);
		}
	};
}
