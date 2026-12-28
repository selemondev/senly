import { trimTrailing } from "@senly/shared";
import type { Job } from "bullmq";
import * as z from "zod";

import {
	type CallbackIntakeEnvelope,
	markReplayedCallback,
	openCallbackIntake,
} from "@/core/payments/inbound/callback-replay";
import { replayConfiguredEvent } from "@/core/payments/inbound/configured";
import { collectPluginCallbackIntakePaths } from "@/core/plugins/callback-intake";
import { unrecoverableError } from "@/core/queue/bullmq";
import type { PaymentContext } from "@/core/types/context";
import type { CallbackIntakeJobData } from "@/core/types/queues.interface";

type Deliver = (request: Request) => Promise<Response>;

const errorEnvelope = z.object({ error: z.object({ code: z.string() }) });

const errorCodeOf = async (response: Response): Promise<string> => {
	const parsed = errorEnvelope.safeParse(
		await response.json().catch(() => null),
	);
	return parsed.success ? parsed.data.error.code : "no error code";
};

export const replayCallbackIntake = (ctx: PaymentContext) => {
	const pluginPaths = collectPluginCallbackIntakePaths(ctx.options.plugins);
	let deliver: Promise<Deliver> | undefined;
	return async (
		job: Job<CallbackIntakeJobData>,
	): Promise<{ status: number }> => {
		if (job.data.kind === "provider_event") {
			await replayConfiguredEvent(ctx, job.data.sealed);
			return { status: 200 };
		}
		let envelope: CallbackIntakeEnvelope;
		try {
			envelope = openCallbackIntake(job.data.sealed, ctx.secret, pluginPaths);
		} catch (error) {
			if (error instanceof z.ZodError) {
				throw unrecoverableError(
					`callback-intake job ${job.id} could not be replayed: its callback path is not registered by any active plugin.`,
				);
			}
			throw unrecoverableError(
				`callback-intake job ${job.id} could not be opened: it was stored under a different instance secret or changed in Redis. Set SENLY_SECRET to the value the intake process ran with, then retry the job.`,
			);
		}
		if (!ctx.baseURL) {
			throw new Error(
				`callback-intake job ${job.id} waits for the base URL. Set baseURL in createSenly or SENLY_URL.`,
			);
		}
		const url = new URL(envelope.path, `${trimTrailing(ctx.baseURL, "/")}/`);
		deliver ??= Promise.all([
			import("@/core/api"),
			import("@/core/context/transaction"),
		]).then(([{ router }, { runWithAdapter }]) => {
			const { handler } = router({ ...ctx });
			return async (request: Request) =>
				await runWithAdapter(ctx.adapter, () => handler(request));
		});
		const send = await deliver;
		const headers = new Headers();
		for (const name of ["content-type", "user-agent"] as const) {
			const value = envelope.headers[name];
			if (value !== null) headers.set(name, value);
		}
		const response = await send(
			markReplayedCallback(
				new Request(url, {
					method: envelope.method,
					headers,
					body: envelope.body,
				}),
				{
					sourceIp: envelope.source_ip,
					receivedAt: new Date(envelope.received_at),
				},
			),
		);
		if (response.ok) return { status: response.status };
		const message = `Replaying callback-intake job ${job.id} to ${url.pathname} answered ${response.status} ${await errorCodeOf(response)}.`;
		if (
			response.status >= 500 ||
			response.status === 404 ||
			response.status === 429
		) {
			throw new Error(message);
		}
		throw unrecoverableError(message);
	};
};
