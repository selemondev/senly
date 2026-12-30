import type { LLMModel } from "./index";
import type { ModelIdentity, StartUsage, TokenUsage, UsageCall } from "./usage";
import { overrideMethods, tokenTotal } from "./usage";
import { isMethod, isModelLabel, isRecord } from "./validation";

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
): model is TanStackTextAdapterLike =>
	"kind" in model &&
	model.kind === "text" &&
	isModelLabel(model.name) &&
	isModelLabel(model.model) &&
	(model.provider === undefined || isModelLabel(model.provider)) &&
	isMethod(model.chatStream) &&
	isMethod(model.structuredOutput) &&
	(model.structuredOutputStream === undefined ||
		isMethod(model.structuredOutputStream));

interface UsageEntry extends TokenUsage {
	provider?: string;
	model?: string;
	promptTokens?: number;
	completionTokens?: number;
	promptTokensDetails?: { cachedTokens?: number };
	completionTokensDetails?: { reasoningTokens?: number };
}

const completeSum = (a?: number, b?: number) =>
	a !== undefined && b !== undefined ? a + b : undefined;

interface UsageReport {
	usage: unknown;
	provider?: unknown;
	model?: unknown;
}

function readUsage(source: UsageReport, fallback: ModelIdentity) {
	const raw = source.usage;
	const entries: readonly unknown[] = Array.isArray(raw) ? raw : [raw];
	if (entries.length === 0) return;
	const vendor = isModelLabel(source.provider)
		? source.provider
		: fallback.vendor;
	const model = isModelLabel(source.model) ? source.model : fallback.model;
	let provider: string | undefined;
	let reportedModel: string | undefined;
	let inputTokens: number | undefined = 0;
	let outputTokens: number | undefined = 0;
	let cachedInputTokens: number | undefined;
	let reasoningTokens: number | undefined;
	let totalTokens = 0;
	for (const value of entries) {
		if (!isRecord(value)) return;
		const entry: UsageEntry = value;
		const input = entry.inputTokens ?? entry.promptTokens;
		const output = entry.outputTokens ?? entry.completionTokens;
		const cached =
			entry.cachedInputTokens ?? entry.promptTokensDetails?.cachedTokens;
		const reasoning =
			entry.reasoningTokens ?? entry.completionTokensDetails?.reasoningTokens;
		const total = tokenTotal({
			inputTokens: input,
			outputTokens: output,
			cachedInputTokens: cached,
			reasoningTokens: reasoning,
			totalTokens: entry.totalTokens,
		});
		if (total === undefined) return;
		inputTokens = completeSum(inputTokens, input);
		outputTokens = completeSum(outputTokens, output);
		if (cached !== undefined)
			cachedInputTokens = (cachedInputTokens ?? 0) + cached;
		if (reasoning !== undefined)
			reasoningTokens = (reasoningTokens ?? 0) + reasoning;
		totalTokens += total;
		if (isModelLabel(entry.provider))
			provider =
				provider === undefined || provider === entry.provider
					? entry.provider
					: vendor;
		if (isModelLabel(entry.model))
			reportedModel =
				reportedModel === undefined || reportedModel === entry.model
					? entry.model
					: model;
	}
	return {
		identity: { vendor: provider ?? vendor, model: reportedModel ?? model },
		usage: {
			inputTokens,
			outputTokens,
			totalTokens,
			cachedInputTokens,
			reasoningTokens,
		},
	};
}

export const meterTanStackAI = <Adapter extends TanStackTextAdapterLike>(
	adapter: Adapter,
	start: StartUsage,
): Adapter => {
	const identity = {
		vendor: adapter.provider ?? adapter.name,
		model: adapter.model,
	};
	const record = (call: UsageCall, cause: unknown) => {
		try {
			if (!isRecord(cause) || !("usage" in cause)) return;
			const report = readUsage(cause, identity);
			if (report) call.send(report.identity, report.usage);
		} catch {
			call.missing();
		}
	};
	const meter = (method: TanStackTextAdapterLike["chatStream"]) =>
		async function* (options: never) {
			const call = start();
			try {
				for await (const chunk of method.call(adapter, options)) {
					if (chunk.type === "RUN_FINISHED" || chunk.type === "RUN_ERROR") {
						record(call, chunk);
					}
					if (chunk.type === "RUN_ERROR" && "error" in chunk)
						record(call, chunk.error);
					yield chunk;
				}
			} catch (error) {
				record(call, error);
				throw error;
			} finally {
				try {
					call.missing();
				} finally {
					call.finish();
				}
			}
		};
	const structuredOutput = async (options: never) => {
		const call = start();
		try {
			const result = await adapter.structuredOutput(options);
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
	const methods = new Map<PropertyKey, object>([
		["chatStream", meter(adapter.chatStream)],
		["structuredOutput", structuredOutput],
	]);
	if (adapter.structuredOutputStream) {
		methods.set(
			"structuredOutputStream",
			meter(adapter.structuredOutputStream),
		);
	}
	return overrideMethods(adapter, methods);
};
