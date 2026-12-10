import { ApiError } from "@senly/errors";
import type { PublicLogger } from "@senly/logger";
import { getEnvVar } from "@senly/std-env";
import * as z from "zod";

import { errorResponse } from "@/core/api/error-response";
import { withPublicNoStore } from "@/core/api/middlewares/public-no-store";
import {
	requestIdFor,
	withRequestIdHeader,
} from "@/core/api/middlewares/request-id";
import { realClock } from "@/core/context/clock";
import type { ApiErrorEnvelope } from "@/core/errors";
import {
	assertInboundSourceNotBlocked,
	inboundSource,
	recordInboundFailure,
} from "@/core/payments/inbound/failure-limit";
import {
	sourceRefusal,
	toInboundRequest,
} from "@/core/payments/inbound/pipeline";
import { collectPluginCallbackIntake } from "@/core/plugins/callback-intake";
import {
	C2B_VALIDATION_PATH,
	DARAJA_CALLBACK_PATHS,
} from "@/core/providers/daraja/callback-paths";
import { sealCallbackIntake } from "@/core/providers/daraja/callback-replay";
import { buildC2BValidationResponse } from "@/core/providers/daraja/contracts";
import { configuredDarajaShortCode } from "@/core/providers/daraja/utils";
import type { PaymentContext } from "@/core/types/context";
import type { CallbackIntakeJobData } from "@/core/types/queues.interface";
import { getCallbackSourceIp } from "@/core/utils/request-ip";

export const CALLBACK_INTAKE_JOB = "callback-intake";

export const MAX_INTAKE_BODY_BYTES = 65_536;

export const MAX_WAITING_INTAKE_JOBS = 50_000;

const INTAKE_RETRY_AFTER_SECONDS = 30;

export const isIntakeRun = (): boolean => getEnvVar("SENLY_INTAKE") === "1";

export const logIntakeStart = (logger: PublicLogger): void => {
	logger.logWarning(
		`SENLY_INTAKE=1: this process stores Daraja callbacks as callback-intake jobs and starts no worker or scheduler. Every other route answers 503 and the readiness route answers status intake. Run senly migrate, then start the new build without SENLY_INTAKE to replay the stored callbacks.`,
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

const tooLarge = (size: number, requestId: string): ApiError => {
	const error = new ApiError(
		`The Daraja callback body is ${size} bytes. Intake mode stores bodies of at most ${MAX_INTAKE_BODY_BYTES} bytes.`,
		"REQUEST_BODY_TOO_LARGE",
		413,
		{ limit_bytes: MAX_INTAKE_BODY_BYTES },
		requestId,
		realClock.now().getTime(),
	);
	error.guidance = {
		action: `Send Daraja callback bodies of at most ${MAX_INTAKE_BODY_BYTES} bytes.`,
		agent: {
			retry: "none",
			needs_customer: false,
			instruction: `Do not resend this body; a Daraja callback body is at most ${MAX_INTAKE_BODY_BYTES} bytes.`,
		},
	};
	return error;
};

const readBoundedBody = async (
	request: Request,
	requestId: string,
): Promise<Uint8Array> => {
	const declared = Number(request.headers.get("content-length"));
	if (declared > MAX_INTAKE_BODY_BYTES) throw tooLarge(declared, requestId);
	const bytes = new Uint8Array(await request.arrayBuffer());
	if (bytes.byteLength > MAX_INTAKE_BODY_BYTES) {
		throw tooLarge(bytes.byteLength, requestId);
	}
	return bytes;
};

const validationShortCode = z.object({
	BusinessShortCode: z.union([z.string(), z.number()]),
});

const foreignShortCode = (body: string): string | null => {
	let parsed: unknown;
	try {
		parsed = JSON.parse(body);
	} catch {
		return null;
	}
	const callback = validationShortCode.safeParse(parsed);
	if (!callback.success) return null;
	let configured: string;
	try {
		configured = configuredDarajaShortCode();
	} catch {
		return null;
	}
	const shortCode = String(callback.data.BusinessShortCode).trim();
	return shortCode === configured ? null : shortCode;
};

type IntakeResponseBody =
	| ReturnType<typeof buildC2BValidationResponse>
	| { ResultCode: number; ResultDesc: string }
	| ApiErrorEnvelope;

export const answerIntakeRequest = async (
	ctx: PaymentContext,
	request: Request,
	{ maxWaitingJobs = MAX_WAITING_INTAKE_JOBS } = {},
): Promise<Response | null> => {
	const basePath = new URL(ctx.baseURL).pathname.replace(/\/+$/, "");
	const url = new URL(request.url);
	const corePath =
		request.method === "POST"
			? DARAJA_CALLBACK_PATHS.find(
					(candidate) => url.pathname === `${basePath}/${candidate}`,
				)
			: undefined;
	const pluginEntry =
		corePath || request.method !== "POST"
			? undefined
			: collectPluginCallbackIntake(ctx.options.plugins).find(
					(candidate) => url.pathname === `${basePath}/${candidate.path}`,
				);
	const path = corePath ?? pluginEntry?.path;
	if (!path) return null;
	const requestId = requestIdFor(request);
	const respond = (
		body: IntakeResponseBody,
		status: number,
		headers?: Record<string, string>,
	) =>
		withPublicNoStore(
			withRequestIdHeader(Response.json(body, { status, headers }), requestId),
			request,
			basePath,
		);
	try {
		const receivedAt = realClock.now();
		const owner = corePath
			? ctx.paymentRegistry
					.router()
					.byInboundPath("POST", `/${corePath}`, { testClock: true })
			: (() => {
					const adapter = pluginEntry
						? ctx.paymentRegistry.inboundAdapterForPort(pluginEntry.verifyVia, {
								testClock: true,
							})
						: null;
					return adapter && pluginEntry
						? { adapter, route: pluginEntry.path }
						: null;
				})();
		if (!owner) {
			throw unavailable(
				`No active payment provider serves ${path}; the callback was not stored.`,
				requestId,
			);
		}
		const sourceIp = getCallbackSourceIp(request, ctx.options);
		const from = inboundSource(owner.adapter.id, sourceIp);
		await assertInboundSourceNotBlocked(ctx.options, from, requestId);
		const bytes = await readBoundedBody(request, requestId);
		const verdict = await ctx.paymentRegistry
			.callsFor(owner.adapter)
			.verify(toInboundRequest(request, owner.route, sourceIp, bytes));
		if (!verdict.ok) {
			throw unavailable(
				"The callback source could not be checked; the callback was not stored.",
				requestId,
			);
		}
		if (verdict.value !== "trusted" || sourceIp === null) {
			await recordInboundFailure(ctx.options, from);
			throw sourceRefusal(sourceIp);
		}
		const body = new TextDecoder().decode(bytes);
		const refusedShortCode =
			corePath === C2B_VALIDATION_PATH ? foreignShortCode(body) : null;
		if (refusedShortCode !== null) {
			const loggedShortCode = /^\d{1,10}$/.test(refusedShortCode)
				? refusedShortCode
				: null;
			ctx.logger.warn(
				loggedShortCode === null
					? "Refused a paybill payment for a short code this server does not serve"
					: `Refused a paybill payment for short code ${loggedShortCode}: this server does not serve it`,
				{
					domain: "runtime",
					request: { requestId },
					action: "intake.c2b_refused",
					outcome: "failed",
					details: {
						short_code: loggedShortCode,
						received_at: receivedAt.toISOString(),
					},
				},
			);
			return respond(
				buildC2BValidationResponse({
					accepted: false,
					result_code: "C2B00015",
				}),
				200,
			);
		}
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
				`Refused a Daraja callback: ${maxWaitingJobs} callback-intake jobs are waiting. Finish senly migrate, then start the new build without SENLY_INTAKE to replay them.`,
				{ ...logFields, action: "intake.full", outcome: "failed" },
			);
			throw unavailable(
				`${maxWaitingJobs} callbacks are waiting for replay; the callback was not stored.`,
				requestId,
			);
		}
		ctx.logger.info("Stored a Daraja callback as a callback-intake job", {
			...logFields,
			action: "intake.stored",
			outcome: "success",
			details: { path, job_id: job.id ?? null, source_ip: sourceIp },
		});
		return respond(
			corePath === C2B_VALIDATION_PATH
				? buildC2BValidationResponse({ accepted: true })
				: { ResultCode: 0, ResultDesc: "Accepted" },
			200,
		);
	} catch (error) {
		const response = errorResponse(error, requestId);
		return respond(response.body, response.status, response.headers);
	}
};
