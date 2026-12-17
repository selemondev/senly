import type { Job } from "bullmq";
import * as z from "zod";

import { collectPluginCallbackIntakePaths } from "@/core/plugins/callback-intake";
import { C2B_VALIDATION_PATH } from "@/core/providers/daraja/callback-paths";
import {
	type CallbackIntakeEnvelope,
	markReplayedCallback,
	openCallbackIntake,
} from "@/core/providers/daraja/callback-replay";
import { unrecoverableError } from "@/core/queue/bullmq";
import type { PaymentContext } from "@/core/types/context";
import type { CallbackIntakeJobData } from "@/core/types/queues.interface";

type Deliver = (request: Request) => Promise<Response>;

type ReplayResult =
	| { status: number }
	| { skipped: "c2b_validation_answered_at_intake" };

const errorEnvelope = z.object({ error: z.object({ code: z.string() }) });

const errorCodeOf = async (response: Response): Promise<string> => {
	const parsed = errorEnvelope.safeParse(
		await response.json().catch(() => null),
	);
	return parsed.success ? parsed.data.error.code : "no error code";
};

export const replayCallbackIntake = (ctx: PaymentContext) => {
	const allowedExtraPaths = collectPluginCallbackIntakePaths(
		ctx.options.plugins,
	);
	let deliver: Promise<Deliver> | undefined;
	return async (job: Job<CallbackIntakeJobData>): Promise<ReplayResult> => {
		let envelope: CallbackIntakeEnvelope;
		try {
			envelope = openCallbackIntake(
				job.data.sealed,
				ctx.secret,
				allowedExtraPaths,
			);
		} catch (error) {
			if (error instanceof z.ZodError) {
				throw unrecoverableError(
					`callback-intake job ${job.id} could not be replayed: its callback path is not registered by any active plugin or core callback route.`,
				);
			}
			throw unrecoverableError(
				`callback-intake job ${job.id} could not be opened: it was stored under a different instance secret or changed in Redis. Set SENLY_SECRET to the value the intake process ran with, then retry the job.`,
			);
		}
		if (envelope.path.split("?")[0] === C2B_VALIDATION_PATH) {
			return { skipped: "c2b_validation_answered_at_intake" };
		}
		if (!ctx.baseURL) {
			throw new Error(
				`callback-intake job ${job.id} waits for the base URL. Set baseURL in createSenly or SENLY_URL.`,
			);
		}
		const url = new URL(envelope.path, `${ctx.baseURL.replace(/\/+$/, "")}/`);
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
