import { ApiError } from "@senly/errors";
import type { PublicLogger } from "@senly/logger";
import { trimTrailing } from "@senly/shared";
import { getEnvVar } from "@senly/std-env";

import { errorResponse } from "@/core/api/error-response";
import { withPublicNoStore } from "@/core/api/middlewares/public-no-store";
import {
	requestIdFor,
	withRequestIdHeader,
} from "@/core/api/middlewares/request-id";
import { realClock } from "@/core/context/clock";
import { isAllowedIp } from "@/core/payments/inbound/callback-ip";
import { sealCallbackIntake } from "@/core/payments/inbound/callback-replay";
import {
	assertInboundSourceNotBlocked,
	inboundSource,
	recordInboundFailure,
} from "@/core/payments/inbound/failure-limit";
import {
	sourceRefusal,
	readInboundBody,
} from "@/core/payments/inbound/pipeline";
import { collectPluginCallbackIntake } from "@/core/plugins/callback-intake";
import type { PaymentContext } from "@/core/types/context";
import type { CallbackIntakeJobData } from "@/core/types/queues.interface";
import { getCallbackSourceIp } from "@/core/utils/request-ip";

export const CALLBACK_INTAKE_JOB = "callback-intake";

export const MAX_WAITING_INTAKE_JOBS = 50_000;

const INTAKE_RETRY_AFTER_SECONDS = 30;

export const isIntakeRun = (): boolean => getEnvVar("SENLY_INTAKE") === "1";

export const logIntakeStart = (logger: PublicLogger): void => {
	logger.logWarning(
		`SENLY_INTAKE=1: this process stores payment callbacks as callback-intake jobs and starts no worker or scheduler. Every other route answers 503 and the readiness route answers status intake. Run senly migrate, then start the new build without SENLY_INTAKE to replay the stored callbacks.`,
		{ domain: "runtime", action: "intake.started", outcome: "degraded" },
	);
};

const unavailable = (message: string, requestId: string): ApiError => {
	const error = new ApiError(
		message,
		"SERVICE_UNAVAILABLE",
		503,
		{ retry_after: INTAKE_RETRY_AFTER_SECONDS },
		requestId,
		realClock.now().getTime(),
	);
	error.headers = { "Retry-After": String(INTAKE_RETRY_AFTER_SECONDS) };
	return error;
};

const hasActiveSource = (
	{ configured, activation }: PaymentContext["paymentRegistry"],
	port: "collect" | "payout",
): boolean => {
	if (!configured) return false;
	if (port === "payout") return configured.payoutSources.length > 0;
	return (
		activation?.providers.some(
			(provider) =>
				provider.status === "active" &&
				configured.sources.some(
					(source) => source.registration === provider.key,
				) &&
				provider.networks.some(
					(network) =>
						network.state === "active" && network.ports.includes("collect"),
				),
		) ?? false
	);
};

export const answerIntakeRequest = async (
	ctx: PaymentContext,
	request: Request,
	{ maxWaitingJobs = MAX_WAITING_INTAKE_JOBS } = {},
): Promise<Response | null> => {
	const basePath = trimTrailing(new URL(ctx.baseURL).pathname, "/");
	const url = new URL(request.url);
	if (request.method !== "POST") return null;
	const entry = collectPluginCallbackIntake(ctx.options.plugins).find(
		(candidate) => url.pathname === `${basePath}/${candidate.path}`,
	);
	if (!entry) return null;
	const { path, relay } = entry;
	const requestId = requestIdFor(request);
	const respond = (response: Response) =>
		withPublicNoStore(
			withRequestIdHeader(response, requestId),
			request,
			basePath,
		);
	try {
		const receivedAt = realClock.now();
		if (!relay || !hasActiveSource(ctx.paymentRegistry, entry.verifyVia)) {
			throw unavailable(
				`No callback policy and active provider are available for ${path}. The callback was not stored.`,
				requestId,
			);
		}
		const sourceIp = getCallbackSourceIp(request, ctx.options);
		const from = inboundSource(entry.pluginId, sourceIp);
		await assertInboundSourceNotBlocked(ctx.options, from, requestId);
		if (sourceIp === null || !isAllowedIp(relay.allowedIps, sourceIp)) {
			await recordInboundFailure(ctx.options, from);
			throw sourceRefusal(sourceIp);
		}
		const body = new TextDecoder().decode(
			await readInboundBody(request, requestId),
		);
		const queue = ctx.internalQueues?.callbackIntake;
		if (!queue) {
			throw unavailable(
				"The callback-intake queue is not running; the callback was not stored.",
				requestId,
			);
		}
		const token = url.searchParams.get("t");
		const data: CallbackIntakeJobData = {
			sealed: sealCallbackIntake(
				{
					method: "POST",
					path:
						token === null
							? path
							: `${path}?${new URLSearchParams({ t: token }).toString()}`,
					headers: {
						"content-type": request.headers.get("content-type"),
						"content-length": request.headers.get("content-length"),
						"user-agent": request.headers.get("user-agent"),
					},
					body,
					source_ip: sourceIp,
					received_at: receivedAt.getTime(),
				},
				ctx.secret,
			),
			size: Buffer.byteLength(body),
		};
		const logFields = {
			domain: "runtime",
			request: { requestId },
			details: { path },
		} as const;
		let job: { id?: string } | null;
		try {
			job =
				(await queue.getWaitingCount()) >= maxWaitingJobs
					? null
					: await queue.add(CALLBACK_INTAKE_JOB, data);
		} catch (error) {
			ctx.logger.error(
				error instanceof Error ? error : new Error(String(error)),
				{ ...logFields, action: "intake.store_failed", outcome: "failed" },
			);
			throw unavailable(
				"Redis refused the callback-intake job; the callback was not stored.",
				requestId,
			);
		}
		if (!job) {
			ctx.logger.error(
				`Refused a plugin callback: ${maxWaitingJobs} callback-intake jobs are waiting. Finish senly migrate, then start the new build without SENLY_INTAKE to replay them.`,
				{ ...logFields, action: "intake.full", outcome: "failed" },
			);
			throw unavailable(
				`${maxWaitingJobs} callbacks are waiting for replay; the callback was not stored.`,
				requestId,
			);
		}
		ctx.logger.info("Stored a plugin callback as a callback-intake job", {
			...logFields,
			action: "intake.stored",
			outcome: "success",
			details: { path, job_id: job.id ?? null, source_ip: sourceIp },
		});
		return respond(
			new Response(relay.responseBody, {
				headers: { "content-type": "application/json" },
			}),
		);
	} catch (error) {
		const response = errorResponse(error, requestId, {
			paymentRegistry: ctx.paymentRegistry,
		});
		return respond(
			Response.json(response.body, {
				status: response.status,
				headers: response.headers,
			}),
		);
	}
};
