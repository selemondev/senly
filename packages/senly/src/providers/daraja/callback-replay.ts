import * as z from "zod";

import { realClock } from "@/core/context/clock";
import { DARAJA_CALLBACK_PATHS } from "@/core/providers/daraja/callback-paths";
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

const callbackIntakeEnvelope = z.object({
	method: z.literal("POST"),
	path: z
		.string()
		.refine((path) =>
			DARAJA_CALLBACK_PATHS.some(
				(callbackPath) =>
					path === callbackPath || path.startsWith(`${callbackPath}?`),
			),
		),
	headers: z.object({
		"content-type": z.string().nullable(),
		"content-length": z.string().nullable(),
		"user-agent": z.string().nullable(),
	}),
	body: z.string(),
	source_ip: z.string().min(1),
	received_at: z.number().int().positive(),
});

export type CallbackIntakeEnvelope = z.infer<typeof callbackIntakeEnvelope>;

export const sealCallbackIntake = (
	envelope: CallbackIntakeEnvelope,
	instanceSecret: string,
): string =>
	sealSecret(JSON.stringify(envelope), instanceSecret, "callback-intake");

export const openCallbackIntake = (
	sealed: string,
	instanceSecret: string,
): CallbackIntakeEnvelope =>
	callbackIntakeEnvelope.parse(
		JSON.parse(openSecret(sealed, instanceSecret, "callback-intake")),
	);
