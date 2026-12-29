import * as z from "zod";

const allowedIps = z
	.array(z.union([z.ipv4(), z.ipv6()]))
	.min(1)
	.readonly();
const label = z.string().trim().min(1).optional();
const contentType = z.enum(["application/json", "text/plain"]).optional();

const relayPolicy = z.discriminatedUnion("delivery", [
	z.strictObject({
		delivery: z.literal("queue"),
		allowedIps,
		responseBody: z.string(),
		contentType,
		label,
	}),
	z.strictObject({
		delivery: z.literal("forward"),
		allowedIps: allowedIps.optional(),
		label,
	}),
	z.strictObject({
		delivery: z.literal("validation"),
		allowedIps: allowedIps.optional(),
		rejectionBody: z.string().min(1).optional(),
		contentType,
		label,
	}),
	z.strictObject({ delivery: z.literal("return"), label }),
]);

export type CallbackRelayPolicy = Readonly<z.infer<typeof relayPolicy>>;

export type CallbackRelayByKind = {
	event: Extract<CallbackRelayPolicy, { delivery: "queue" | "forward" }>;
	validation: Extract<CallbackRelayPolicy, { delivery: "validation" }>;
	return: Extract<CallbackRelayPolicy, { delivery: "return" }>;
};

export function resolveCallbackRelay(
	type: keyof CallbackRelayByKind,
	input?: CallbackRelayPolicy,
): CallbackRelayPolicy {
	const result = relayPolicy.safeParse(
		input === undefined
			? { delivery: type === "event" ? "forward" : type }
			: input,
	);
	if (
		!result.success ||
		(type === "event"
			? result.data.delivery !== "queue" && result.data.delivery !== "forward"
			: result.data.delivery !== type)
	)
		throw new TypeError(
			`Invalid relay policy for a callback of type "${type}".`,
		);
	return Object.freeze(result.data);
}
