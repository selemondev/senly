import { createHash } from "node:crypto";

import { IngestionError } from "./errors";
import type { IngestionPipeline } from "./ingestion";
import type { JsonValue, ReadingClient } from "./types";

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
	/** The reading id that bills a redelivered message once. Defaults to a hash of the topic and payload. */
	id?: MessageField<string | undefined>;
	/** Defaults to 1, so the broker redelivers messages sent while the subscriber was away. */
	qos?: MqttQos;
}

export interface MqttSubscription {
	readonly filter: string;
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

const parseJson = (payload: Uint8Array): JsonValue | undefined => {
	try {
		const parsed: JsonValue = JSON.parse(utf8.decode(payload));
		return parsed;
	} catch {
		return undefined;
	}
};

const valueAt = (json: JsonValue | undefined, path: string) => {
	let current = json;
	for (const key of path.split(".")) {
		if (!(current instanceof Object) || Array.isArray(current))
			return undefined;
		current = current[key];
	}
	return current;
};

const numberOf = (value: JsonValue | undefined) =>
	Number.isFinite(value) ? Number(value) : undefined;

const textOf = (value: JsonValue | undefined) =>
	value === undefined ||
	value === null ||
	value instanceof Object ||
	value === ""
		? undefined
		: String(value);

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

const hashOf = (message: MqttMessage) =>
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
	const readId = fieldReader(options.id, textOf) ?? hashOf;
	const chains = new Map<string, Promise<void>>();

	const invalid = (message: MqttMessage, reason: string) =>
		pipeline.report(
			new IngestionError(
				"INVALID_MESSAGE",
				`MQTT message on ${message.topic} was skipped: ${reason}`,
			),
		);

	const handle = async (message: MqttMessage, arrivedAt: number) => {
		try {
			const customer = await (readCustomer
				? readCustomer(message)
				: message.params.customer);
			if (!customer) return invalid(message, "no customer");
			const value = readValue(message);
			if (value === undefined) return invalid(message, "no numeric value");
			const device =
				readDevice?.(message) ?? message.params.device ?? message.topic;
			await pipeline
				.client({ externalCustomerId: customer, device })
				.record(value, {
					at: readAt?.(message) ?? arrivedAt,
					id: readId(message),
				});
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
		const message = { topic, params, payload, json: parseJson(payload) };
		const next = (chains.get(topic) ?? Promise.resolve()).then(() =>
			handle(message, arrivedAt),
		);
		chains.set(topic, next);
		void next.then(() => {
			if (chains.get(topic) === next) chains.delete(topic);
		});
	};

	client.on("message", listener);
	try {
		await client.subscribeAsync(filter, { qos: options.qos ?? 1 });
	} catch (error) {
		client.removeListener("message", listener);
		throw error;
	}

	const close = async () => {
		client.removeListener("message", listener);
		await Promise.all(chains.values());
	};

	return {
		filter,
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
