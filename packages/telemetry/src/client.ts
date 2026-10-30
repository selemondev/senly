import { type TelemetryOptions, resolveTelemetryConfig } from "./config.js";
import { getTelemetryEnvironment } from "./environment.js";
import { getSessionId, resolveAnonymousId, resolveProjectId } from "./ids.js";
import {
	MAX_BODY_BYTES,
	MAX_EVENTS_PER_BATCH,
	TELEMETRY_SCHEMA_VERSION,
	type TelemetryEvent,
	type TelemetryEventName,
	type TelemetryPackageName,
	type TelemetryPropertiesFor,
	telemetryEventSchema,
	telemetryPropertiesSchemas,
} from "./schema.js";
import {
	getTelemetrySettingsPath,
	readTelemetrySettings,
	updateTelemetrySettings,
} from "./store.js";

export const TELEMETRY_TIMEOUT_MS = 1500;

export type TelemetryClientOptions = TelemetryOptions & {
	packageName: TelemetryPackageName;
	senlyVersion: string;
	cwd?: string;
};

export type TelemetryClient = {
	readonly enabled: boolean;
	readonly debug: boolean;
	record<E extends TelemetryEventName>(
		event: E,
		properties: TelemetryPropertiesFor<E>,
	): void;
	flush(): Promise<void>;
};

type QueuedEvent = {
	event: TelemetryEventName;
	properties: unknown;
	timestamp: string;
};

const debugLog = (message: string) =>
	console.error(`[senly telemetry] ${message}`);

function encodeWithinLimit(events: TelemetryEvent[]): string {
	const encoder = new TextEncoder();
	let body = JSON.stringify({ events });
	while (
		events.length > 1 &&
		encoder.encode(body).byteLength > MAX_BODY_BYTES
	) {
		events.pop();
		body = JSON.stringify({ events });
	}
	return body;
}

export async function createTelemetry(
	options: TelemetryClientOptions,
): Promise<TelemetryClient> {
	const config = await resolveTelemetryConfig(options);
	const queue: QueuedEvent[] = [];
	let ids: Promise<[string, string | null]> | undefined;

	async function send(
		pending: QueuedEvent[],
		signal: AbortSignal,
	): Promise<void> {
		ids ??= Promise.all([resolveAnonymousId(), resolveProjectId(options.cwd)]);
		const [anonymousId, projectId] = await ids;
		const shared = {
			schemaVersion: TELEMETRY_SCHEMA_VERSION,
			anonymousId,
			projectId,
			sessionId: getSessionId(),
			packageName: options.packageName,
			senlyVersion: options.senlyVersion,
			environment: getTelemetryEnvironment(),
		};
		const events: TelemetryEvent[] = [];
		for (const item of pending) {
			const parsed = telemetryEventSchema.safeParse({ ...shared, ...item });
			if (parsed.success) events.push(parsed.data);
			else if (config.debug)
				debugLog(`dropped ${item.event}: ${parsed.error.message}`);
		}
		if (events.length === 0) return;
		const body = encodeWithinLimit(events);
		if (config.debug) {
			debugLog(JSON.stringify(JSON.parse(body), null, 2));
			return;
		}
		if (typeof globalThis.fetch !== "function") return;
		const response = await fetch(`${config.endpoint}/v1/events`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body,
			signal,
		});
		await response.body?.cancel();
	}

	return {
		enabled: config.enabled,
		debug: config.debug,
		record(event, properties) {
			if (!config.enabled) return;
			const schema = telemetryPropertiesSchemas[event];
			const parsed = schema?.safeParse(properties);
			if (!parsed?.success) {
				if (config.debug)
					debugLog(
						`dropped ${String(event)}: ${parsed?.error.message ?? "unknown event"}`,
					);
				return;
			}
			if (queue.length >= MAX_EVENTS_PER_BATCH) {
				if (config.debug) debugLog(`dropped ${event}: batch is full`);
				return;
			}
			queue.push({
				event,
				properties: parsed.data,
				timestamp: new Date().toISOString(),
			});
		},
		async flush() {
			if (queue.length === 0) return;
			const pending = queue.splice(0);
			const controller = new AbortController();
			let timer: ReturnType<typeof setTimeout> | undefined;
			const timeout = new Promise<void>((resolve) => {
				timer = setTimeout(() => {
					controller.abort();
					resolve();
				}, TELEMETRY_TIMEOUT_MS);
				if (typeof timer === "object" && "unref" in timer) timer.unref();
			});
			try {
				await Promise.race([send(pending, controller.signal), timeout]);
			} catch {
			} finally {
				clearTimeout(timer);
			}
		},
	};
}

export async function shouldShowNotice(
	options?: TelemetryOptions,
): Promise<boolean> {
	return (
		(await resolveTelemetryConfig(options)).enabled &&
		(await getTelemetrySettingsPath()) !== null &&
		(await readTelemetrySettings()).noticeShownAt === undefined
	);
}

export function markNoticeShown(): Promise<boolean> {
	return updateTelemetrySettings({ noticeShownAt: new Date().toISOString() });
}

export function setTelemetryEnabled(enabled: boolean): Promise<boolean> {
	return updateTelemetrySettings({ enabled });
}
