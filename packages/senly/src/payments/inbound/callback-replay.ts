import * as z from "zod";

import { realClock } from "@/core/context/clock";
import { openSecret, sealSecret } from "@/core/security/secret-box";

export interface ReplayedCallback {
	sourceIp: string;
	receivedAt: Date;
}

const replayedCallbacks = new WeakMap<Request, ReplayedCallback>();

export const markReplayedCallback = (
	request: Request,
	replay: ReplayedCallback,
): Request => {
	replayedCallbacks.set(request, replay);
	return request;
};

export const replayedCallbackSourceIp = (request: Request): string | null =>
	replayedCallbacks.get(request)?.sourceIp ?? null;

export const callbackReceivedAt = (request: Request | undefined): Date =>
	(request && replayedCallbacks.get(request)?.receivedAt) ?? realClock.now();

const isAllowedCallbackPath = (
	path: string,
	pluginPaths: readonly string[] = [],
): boolean =>
	pluginPaths.some(
		(callbackPath) =>
			callbackPath.length > 0 &&
			(path === callbackPath || path.startsWith(`${callbackPath}?`)),
	);

const callbackIntakeEnvelopeSchema = (pluginPaths: readonly string[] = []) =>
	z.object({
		method: z.literal("POST"),
		path: z.string().refine((path) => isAllowedCallbackPath(path, pluginPaths)),
		headers: z.object({
			"content-type": z.string().nullable(),
			"content-length": z.string().nullable(),
			"user-agent": z.string().nullable(),
		}),
		body: z.string(),
		source_ip: z.string().min(1),
		received_at: z.number().int().positive(),
	});

const baseCallbackIntakeEnvelope = callbackIntakeEnvelopeSchema();

export type CallbackIntakeEnvelope = z.infer<typeof baseCallbackIntakeEnvelope>;

export const sealCallbackIntake = (
	envelope: CallbackIntakeEnvelope,
	instanceSecret: string,
): string =>
	sealSecret(JSON.stringify(envelope), instanceSecret, "callback-intake");

export const openCallbackIntake = (
	sealed: string,
	instanceSecret: string,
	pluginPaths: readonly string[] = [],
): CallbackIntakeEnvelope =>
	callbackIntakeEnvelopeSchema(pluginPaths).parse(
		JSON.parse(openSecret(sealed, instanceSecret, "callback-intake")),
	);
