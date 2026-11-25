import { ApiError } from "@senly/errors";
import { SENLY_BASE_ERROR_CODES } from "@senly/errors/base-error-codes";
import { ProviderCallbackOutcome } from "@senly/shared";

import type { ProviderCallFailure } from "@/core/circuit-breaker/provider-call-policy";
import { realClock } from "@/core/context/clock";
import type {
	InboundRequest,
	InboundResponse,
	InboundResult,
} from "@/core/payments/contract";
import type { PaymentContext } from "@/core/types/context";
import { getCallbackSourceIp } from "@/core/utils/request-ip";

import {
	type CallbackLog,
	type CallbackLogClose,
	type CallbackLogOutcome,
	callbackErrorClose,
	closeCallbackLog,
	openCallbackLog,
	storeCallbackBody,
	storedCallbackBody,
} from "./callback-log";
import {
	assertInboundSourceNotBlocked,
	inboundSource,
	recordInboundFailure,
} from "./failure-limit";

export const MAX_INBOUND_BODY_BYTES = 65_536;

export const INBOUND_EVENT_ACCOUNT = "default";

export const UNPARSEABLE_PROVIDER_CODE = "unparseable";

export type InboundContext = Pick<
	PaymentContext,
	"options" | "internalAdapter" | "paymentRegistry" | "logger"
> & { requestId?: string | null };

export interface AcceptedInbound {
	provider: string;
	request: InboundRequest;
	log: CallbackLog;
	result: Extract<InboundResult, { kind: "accepted" }>;
}

export interface InboundApplied {
	outcome: CallbackLogOutcome;
	response?: InboundResponse;
}

const EMPTY_RESPONSE: InboundResponse = { status: 200, headers: {}, body: "" };

export const jsonInboundResponse = <Body>(body: Body): InboundResponse => ({
	status: 200,
	headers: { "content-type": "application/json" },
	body: JSON.stringify(body),
});

const tooLarge = (size: number, requestId: string | null) =>
	new ApiError(
		`The callback body is ${size} bytes. Callback bodies are at most ${MAX_INBOUND_BODY_BYTES} bytes.`,
		"REQUEST_BODY_TOO_LARGE",
		413,
		{ limit_bytes: MAX_INBOUND_BODY_BYTES },
		requestId ?? undefined,
		realClock.now().getTime(),
	);

export const readInboundBody = async (
	request: Request,
	requestId: string | null,
): Promise<Uint8Array> => {
	const declared = Number(request.headers.get("content-length"));
	if (declared > MAX_INBOUND_BODY_BYTES) throw tooLarge(declared, requestId);
	const bytes = new Uint8Array(await request.arrayBuffer());
	if (bytes.byteLength > MAX_INBOUND_BODY_BYTES) {
		throw tooLarge(bytes.byteLength, requestId);
	}
	return bytes;
};

export const toInboundRequest = (
	request: Request,
	route: string,
	sourceIp: string | null,
	body: Uint8Array,
): InboundRequest => ({
	route,
	method: request.method === "GET" ? "GET" : "POST",
	sourceIp,
	headers: Object.fromEntries(request.headers),
	query: Object.fromEntries(new URL(request.url).searchParams),
	body,
});

export const sourceRefusal = (sourceIp: string | null): ApiError =>
	sourceIp === null
		? new ApiError(
				SENLY_BASE_ERROR_CODES.CALLBACK_SOURCE_IP_MISSING.message,
				"CALLBACK_SOURCE_IP_MISSING",
				403,
			)
		: new ApiError(
				`Forbidden callback source IP: ${sourceIp}`,
				"CALLBACK_SOURCE_IP_FORBIDDEN",
				403,
			);

const adapterUnavailable = (
	step: "verify" | "handle",
	failure: ProviderCallFailure,
) =>
	new ApiError(
		`The provider adapter could not ${step} the callback (${failure.kind}); send it again later.`,
		"SERVICE_UNAVAILABLE",
		503,
		{ step, failure: failure.kind },
	);

const unparseable = (
	result: Extract<InboundResult, { kind: "unreadable" }>,
): ApiError =>
	new ApiError(
		result.detail,
		result.code === "BODY_NOT_JSON" ? "INVALID_JSON" : "VALIDATION_ERROR",
		400,
	);

const responseBodyOf = (response: InboundResponse) => {
	if (response.body === "") return null;
	try {
		return JSON.parse(response.body);
	} catch {
		return response.body;
	}
};

const httpResponse = (response: InboundResponse): Response =>
	new Response(response.body === "" ? null : response.body, {
		status: response.status,
		headers: response.headers,
	});

const closeWith = (
	outcome: CallbackLogOutcome,
	response: InboundResponse,
): CallbackLogClose => ({
	...outcome,
	http_status: response.status,
	response_body: responseBodyOf(response),
});

export const receiveInbound = async (
	context: InboundContext,
	request: Request | undefined,
	path: string,
	apply: (accepted: AcceptedInbound) => Promise<InboundApplied>,
): Promise<Response> => {
	const requestId = context.requestId ?? null;
	if (!request) throw sourceRefusal(null);
	const owner = context.paymentRegistry
		.router()
		.byInboundPath(request.method, path, { testClock: true });
	if (!owner) {
		throw new ApiError(
			`No payment provider serves ${request.method} ${path}.`,
			"NOT_FOUND",
			404,
		);
	}
	const provider = owner.adapter.id;
	const sourceIp = getCallbackSourceIp(request, context.options);
	const from = inboundSource(provider, sourceIp);
	await assertInboundSourceNotBlocked(context.options, from, requestId);
	const inbound = toInboundRequest(
		request,
		owner.route,
		sourceIp,
		await readInboundBody(request, requestId),
	);
	const log = await openCallbackLog(context, {
		provider,
		path: new URL(request.url).pathname,
		currency: owner.currency,
		kind: owner.route,
		request: inbound,
	});
	let close: CallbackLogClose | undefined;
	try {
		const calls = context.paymentRegistry.callsFor(owner.adapter);
		const verdict = await calls.verify(inbound);
		if (!verdict.ok) throw adapterUnavailable("verify", verdict.failure);
		if (verdict.value !== "trusted") {
			context.logger.warn(
				`Refused a ${provider} callback from ${sourceIp ?? "an unknown source"}: the provider adapter does not trust this source.`,
				{
					domain: "provider",
					action: "callback.source_ip_forbidden",
					outcome: "failed",
					request: { requestId },
					details: { provider, source_ip: sourceIp, path },
				},
			);
			await recordInboundFailure(context.options, from);
			throw sourceRefusal(sourceIp);
		}

		const handled = await calls.handle(inbound);
		if (!handled.ok) throw adapterUnavailable("handle", handled.failure);
		const result = handled.value;
		if (result.kind === "unreadable") {
			const response = result.response;
			const outcome: CallbackLogOutcome = {
				outcome: ProviderCallbackOutcome.FAILED,
				outcome_code: result.code,
				provider_code: UNPARSEABLE_PROVIDER_CODE,
			};
			if (response === undefined) {
				const refusal = unparseable(result);
				close = {
					...outcome,
					http_status: Number(refusal.statusCode),
				};
				throw refusal;
			}
			close = closeWith(outcome, response);
			return httpResponse(response);
		}
		if (result.kind === "ignored") {
			const response = result.response ?? EMPTY_RESPONSE;
			close = closeWith(
				{
					outcome:
						result.reason === "duplicate"
							? ProviderCallbackOutcome.DUPLICATE
							: ProviderCallbackOutcome.REFUSED,
					outcome_code: result.reason,
				},
				response,
			);
			return httpResponse(response);
		}

		await storeCallbackBody(
			context,
			log,
			storedCallbackBody(result.redactedBody),
		);
		const seen =
			result.eventId === null
				? null
				: await context.internalAdapter.findProviderEventRecord(
						provider,
						INBOUND_EVENT_ACCOUNT,
						result.eventId,
					);
		if (seen) {
			const response = result.response ?? EMPTY_RESPONSE;
			close = closeWith(
				{
					outcome: ProviderCallbackOutcome.DUPLICATE,
					kind: owner.route,
					provider_code: result.providerCode,
					provider_event_record_id: seen.id,
					payment_intent_id: seen.payment_intent_id,
				},
				response,
			);
			return httpResponse(response);
		}

		const applied = await apply({ provider, request: inbound, log, result });
		const response = applied.response ?? result.response ?? EMPTY_RESPONSE;
		close = closeWith(applied.outcome, response);
		return httpResponse(response);
	} catch (error) {
		close ??= callbackErrorClose(error);
		throw error;
	} finally {
		if (close) await closeCallbackLog(context, log, close);
	}
};
