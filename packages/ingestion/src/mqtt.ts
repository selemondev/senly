import { createHash } from "node:crypto";

import { IngestionError } from "./errors";
import type { IngestionPipeline } from "./ingestion";
import { numberOf, parseJson, textOf, valueAt } from "./json";
import { queueLimit } from "./outbox";
import type { JsonValue, ReadingClient, ReadingResult } from "./types";

export type MqttQos = 0 | 1 | 2;

type MessageListener = (topic: string, payload: Uint8Array) => void;

/** The part of an MQTT.js 5 client `subscribe` uses; pass the client `mqtt.connect()` returns. */
export interface MqttClientLike {
	subscribeAsync(
		topic: string,
		options: { qos: MqttQos },
	): Promise<object | undefined>;
	unsubscribeAsync(topic: string): Promise<object | undefined>;
	on(event: "message", listener: MessageListener): object;
	removeListener(event: "message", listener: MessageListener): object;
}

/** One received MQTT message; `params` holds the `{name}` levels of the topic pattern and `json` the parsed payload, if it is JSON. */
export interface MqttMessage {
	topic: string;
	params: Record<string, string>;
	payload: Uint8Array;
	json: JsonValue | undefined;
}

type MessageReader<T> = (message: MqttMessage) => T;

/** A dot path into the JSON payload, such as `energy.total_kwh`, or a function that reads the message. */
export type MessageField<T> = string | MessageReader<T>;

export interface MqttSubscribeOptions {
	/** Topic filter with named levels, such as `sites/{customer}/meters/{device}/energy`; `+`, a trailing `#` and a `$share/<group>/` prefix also work. */
	topic: string;
	/** The pipeline each reading goes to, from `ingestion.strategy(...).ingest(...)`. */
	pipeline: IngestionPipeline<ReadingClient>;
	/** The reading's number. Defaults to a payload that is a bare JSON number, such as `1234.5`. */
	value?: MessageField<number | undefined>;
	/** When the reading was taken: milliseconds, an ISO 8601 string or a Date. Defaults to when the message arrived. */
	at?: MessageField<Date | number | undefined>;
	/** The Senly `external_customer_id`. Defaults to the `{customer}` topic level. */
	customer?: MessageField<string | undefined | Promise<string | undefined>>;
	/** The device name. Defaults to the `{device}` topic level, then the whole topic. */
	device?: MessageField<string | undefined>;
	/** Stable producer ID for DeltaStrategy. Without one, every delivery counts. Pair with a stable at field. */
	id?: MessageField<string | undefined>;
	/** Receives MQTT messages that `record()` did not accept, plus busy retries and queued same-topic messages interrupted on close or failed setup. */
	onUnprocessed?: (
		message: MqttMessage,
		result: ReadingResult,
	) => void | Promise<void>;
	/** Requested subscription QoS. Defaults to 1. Offline delivery requires a persistent session. */
	qos?: MqttQos;
	/** Max queued and running messages across all matching topics. Defaults to 10,000. */
	maxPending?: number;
}

export interface MqttSubscription {
	readonly filter: string;
	stats(): {
		limit: number;
		pending: number;
		saturated: boolean;
		rejected: number;
	};
	/** Stops listening and waits for messages already received; the broker session keeps the subscription for the next start. */
	close(): Promise<void>;
	/** Removes the subscription at the broker, then closes. */
	unsubscribe(): Promise<void>;
}

type Level =
	| { kind: "literal"; value: string }
	| { kind: "param"; name: string }
	| { kind: "single" }
	| { kind: "rest" };

const NAMED_LEVEL = /^\{([A-Za-z_][A-Za-z0-9_]*)\}$/;
const SHARED_PREFIX = /^\$share\/[^/+#]+\//;

const compileTopic = (pattern: string) => {
	const shared = SHARED_PREFIX.exec(pattern)?.[0] ?? "";
	const parts = pattern.slice(shared.length).split("/");
	const levels = parts.map((part, index): Level => {
		const named = NAMED_LEVEL.exec(part);
		if (named?.[1]) return { kind: "param", name: named[1] };
		if (part === "+") return { kind: "single" };
		if (part === "#" && index === parts.length - 1) return { kind: "rest" };
		if (/[{}+#]/.test(part)) {
			throw new Error(`Topic level "${part}" in "${pattern}" is not valid`);
		}
		return { kind: "literal", value: part };
	});
	const filter =
		shared +
		levels
			.map((level) =>
				level.kind === "literal"
					? level.value
					: level.kind === "rest"
						? "#"
						: "+",
			)
			.join("/");
	const match = (topic: string): Record<string, string> | undefined => {
		const names = topic.split("/");
		const rest = levels.at(-1)?.kind === "rest";
		if (
			rest ? names.length < levels.length - 1 : names.length !== levels.length
		) {
			return undefined;
		}
		if (topic.startsWith("$") && levels[0]?.kind !== "literal")
			return undefined;
		const params: Record<string, string> = {};
		for (const [index, level] of levels.entries()) {
			if (level.kind === "rest") break;
			const name = names[index];
			if (name === undefined) return undefined;
			if (level.kind === "literal" && level.value !== name) return undefined;
			if (level.kind === "param") params[level.name] = name;
		}
		return params;
	};
	return { filter, match };
};

const utf8 = new TextDecoder();

const timeOf = (value: JsonValue | undefined) =>
	numberOf(value) ??
	(textOf(value) === undefined ? undefined : Date.parse(String(value)));

const fieldReader = <T>(
	field: MessageField<T> | undefined,
	fromJson: (value: JsonValue | undefined) => T,
): MessageReader<T> | undefined =>
	field instanceof Function
		? field
		: field === undefined
			? undefined
			: (message) => fromJson(valueAt(message.json, field));

/** Opt in only when identical topic and payload bytes always identify one reading. */
export const mqttContentId = (message: MqttMessage) =>
	createHash("sha256")
		.update(message.topic)
		.update("\0")
		.update(message.payload)
		.digest("hex");

/** Subscribes to an MQTT topic and records each message as a reading in `pipeline`. */
export async function subscribe(
	client: MqttClientLike,
	options: MqttSubscribeOptions,
): Promise<MqttSubscription> {
	const { filter, match } = compileTopic(options.topic);
	const { pipeline } = options;
	const readValue =
		fieldReader(options.value, numberOf) ??
		((message: MqttMessage) => numberOf(message.json));
	const readAt = fieldReader(options.at, timeOf);
	const readCustomer = fieldReader(options.customer, textOf);
	const readDevice = fieldReader(options.device, textOf);
	const readId = fieldReader(options.id, textOf);
	const limit = queueLimit(options.maxPending);
	let pending = 0;
	let rejected = 0;
	const chains = new Map<string, Promise<void>>();
	const stopping = new AbortController();
	const interrupted = new Set<string>();

	const invalid = (message: MqttMessage, reason: string) =>
		pipeline.report(
			new IngestionError(
				"INVALID_MESSAGE",
				`MQTT message on ${message.topic} was skipped: ${reason}`,
			),
		);

	const handle = async (message: MqttMessage, arrivedAt: number) => {
		try {
			if (interrupted.has(message.topic)) {
				rejected++;
				await options.onUnprocessed?.(message, {
					status: "retry",
					reason: "SERIES_BUSY",
				});
				return;
			}
			const customer = await (readCustomer
				? readCustomer(message)
				: message.params.customer);
			if (!customer) return invalid(message, "no customer");
			const value = readValue(message);
			if (value === undefined) return invalid(message, "no numeric value");
			const device =
				readDevice?.(message) ?? message.params.device ?? message.topic;
			const target = pipeline.client({ externalCustomerId: customer, device });
			const reading = {
				at: readAt?.(message) ?? arrivedAt,
				id: readId?.(message),
			};
			let result = await target.record(value, reading);
			let delay = 250;
			while (
				result.status === "retry" &&
				result.reason === "SERIES_BUSY" &&
				!stopping.signal.aborted
			) {
				await new Promise<void>((resolve) => {
					const finish = () => {
						clearTimeout(timer);
						stopping.signal.removeEventListener("abort", finish);
						resolve();
					};
					const timer = setTimeout(finish, delay);
					stopping.signal.addEventListener("abort", finish);
				});
				if (stopping.signal.aborted) break;
				delay = Math.min(delay * 2, 5000);
				result = await target.record(value, reading);
			}
			if (result.status === "retry" && result.reason === "SERIES_BUSY")
				interrupted.add(message.topic);
			if (result.status !== "buffered" && result.status !== "persisted") {
				rejected++;
				await options.onUnprocessed?.(message, result);
			}
		} catch (error) {
			pipeline.report(
				new IngestionError(
					"INVALID_MESSAGE",
					`MQTT message on ${message.topic} could not be read`,
					{ cause: error },
				),
			);
		}
	};

	const listener = (topic: string, payload: Uint8Array) => {
		const arrivedAt = Date.now();
		const params = match(topic);
		if (!params) return;
		if (pending >= limit) {
			rejected++;
			pipeline.report(
				new IngestionError(
					"QUEUE_FULL",
					"MQTT subscription capacity exhausted. The message was refused.",
				),
			);
			return;
		}
		pending++;
		const message = {
			topic,
			params,
			payload,
			json: parseJson(utf8.decode(payload)),
		};
		const next = (chains.get(topic) ?? Promise.resolve()).then(() =>
			handle(message, arrivedAt),
		);
		chains.set(topic, next);
		void next.then(() => {
			pending--;
			if (chains.get(topic) === next) chains.delete(topic);
		});
	};

	const close = async () => {
		stopping.abort();
		client.removeListener("message", listener);
		await Promise.all(chains.values());
	};

	client.on("message", listener);
	try {
		await client.subscribeAsync(filter, { qos: options.qos ?? 1 });
	} catch (error) {
		await close();
		throw error;
	}

	return {
		filter,
		stats: () => ({ limit, pending, saturated: pending >= limit, rejected }),
		close,
		unsubscribe: async () => {
			try {
				await client.unsubscribeAsync(filter);
			} finally {
				await close();
			}
		},
	};
}
