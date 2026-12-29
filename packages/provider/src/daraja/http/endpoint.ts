import {
	ApiError,
	type PaymentErrorDefinition,
	providerPaymentError,
} from "@senly/errors";
import type { ErrorGuidance } from "@senly/errors/types";
import type { Status } from "better-call";
import * as z from "zod";

import { MPESA_ERROR_SOURCE } from "../errors";
import { apiErrorFactories } from "../errors/api";
import {
	type Application,
	type ConnectionSettings,
	PROVIDER_ID,
} from "../protocol/settings";
import { runWithSignal } from "./signal";

export const CALL_TIMEOUT_MS = 30_000;
export const INVALID_RESPONSE_CODE = apiErrorFactories.invalidResponse().code;

const getErrorGuidance = (
	definition: PaymentErrorDefinition,
): ErrorGuidance => ({
	action: definition.action,
	agent: definition.agent,
});

export const throwCollectionError = (
	rawCode: string | number,
	status?: number,
	providerMessage?: string,
): never => {
	const { error, definition } = providerPaymentError(
		"collect",
		rawCode,
		new Date(),
		MPESA_ERROR_SOURCE,
	);
	const refusal = new ApiError(
		providerMessage ?? error.message,
		error.code,
		// SAFETY: every payment error statusCode is a literal HTTP status that better-call's Status union lists.
		(status ?? definition.statusCode) as Status,
		{
			type: definition.type,
			action: error.action,
			url: error.url,
			provider_code: error.provider_code,
		},
	);
	refusal.guidance = getErrorGuidance(definition);
	throw refusal;
};

export const refuseWith = (
	context: "payout" | "balance",
	resultCode: string,
): never => {
	const { error, definition } = providerPaymentError(
		context,
		resultCode,
		new Date(),
		MPESA_ERROR_SOURCE,
	);
	const refusal = new ApiError(error.message, error.code, 502, {
		type: error.type,
		action: error.action,
		url: error.url,
		provider_code: error.provider_code,
	});
	refusal.guidance = getErrorGuidance(definition);
	throw refusal;
};

const errorResponseSchema = z.object({
	errorCode: z.string().trim().min(1).optional().catch(undefined),
	errorMessage: z.string().trim().min(1).optional().catch(undefined),
});

const responseCodesSchema = z.object({
	ResponseCode: z.coerce.string().optional().catch(undefined),
	ResultCode: z.coerce.string().optional().catch(undefined),
});

const INVALID_FIELD_CODE = "400.002.02";
const INVALID_PAYLOAD_CODE = "400.002.05";
const PHONE_FIELD = /phone|party\s?a/i;
const SUBSCRIBER_OR_MERCHANT_CODE = "500.001.1001";
const INVALID_CREDENTIALS_CODE = "400.008.01";
const URLS_ALREADY_REGISTERED_CODE = "urls_already_registered";
const INTERNAL_SERVER_ERROR_CODE = "500.003.1001";
const DUPLICATE_REQUEST_CODE = "500.002.1001";
const SERVICE_UNAVAILABLE_CODE = "500.003.02";
const SERVICE_UNAVAILABLE_MESSAGE = /temporarily unavailable/i;
const URLS_ALREADY_REGISTERED_MESSAGE = /urls are already registered/i;
const CREDENTIAL_MESSAGE = /wrong credentials|merchant does not exist/i;
const LOCKED_SUBSCRIBER_MESSAGE =
	/unable to lock subscriber|transaction is already in process for the current subscriber/i;
const RATE_LIMITED_CODE = "429";

const registryCodeFor = (
	errorCode: string | undefined,
	errorMessage: string | undefined,
): string | undefined => {
	if (errorMessage === undefined) return errorCode;
	if (errorCode === INVALID_FIELD_CODE && !PHONE_FIELD.test(errorMessage)) {
		return INVALID_PAYLOAD_CODE;
	}
	if (
		errorCode === SUBSCRIBER_OR_MERCHANT_CODE &&
		CREDENTIAL_MESSAGE.test(errorMessage)
	) {
		return INVALID_CREDENTIALS_CODE;
	}
	if (
		errorCode === DUPLICATE_REQUEST_CODE &&
		SERVICE_UNAVAILABLE_MESSAGE.test(errorMessage)
	) {
		return SERVICE_UNAVAILABLE_CODE;
	}
	if (
		errorCode === INTERNAL_SERVER_ERROR_CODE &&
		URLS_ALREADY_REGISTERED_MESSAGE.test(errorMessage)
	) {
		return URLS_ALREADY_REGISTERED_CODE;
	}
	return errorCode;
};

export interface CallOptions {
	signal: AbortSignal;
}

type RequestPayload = Readonly<Record<string, string | number | undefined>>;

export type TransportResponse = {
	data: unknown;
	error: { status: number } | null;
};

export interface TransportRequest {
	path: string;
	app: Application;
	body: string;
	signal: AbortSignal;
	callDeadline: number;
}
interface RequestSpan {
	setAttribute(key: string, value: string | number): void;
}
export interface ClientOptions {
	settings(): ConnectionSettings;
	callbackURL(): string;
	publicBaseURL(): string | undefined;
	request(input: TransportRequest): Promise<TransportResponse>;
	markRequestNotSent(cause: unknown): void;
	now(): Date;
	trace?<T>(path: string, run: (span?: RequestSpan) => Promise<T>): Promise<T>;
}

export function bindEndpoints(config: ClientOptions) {
	const trace = config.trace ?? ((_, run) => run());
	const send = <Schema extends z.ZodType>(
		path: string,
		payload: RequestPayload,
		schema: Schema,
		signal: AbortSignal,
		app: Application,
	): Promise<z.output<Schema>> =>
		trace(path, async (span) => {
			const callDeadline = config.now().getTime() + CALL_TIMEOUT_MS - 2_000;
			const response = await config.request({
				app,
				path,
				body: JSON.stringify(payload),
				signal: AbortSignal.any([signal, AbortSignal.timeout(CALL_TIMEOUT_MS)]),
				callDeadline,
			});
			if (response.error) {
				const { errorCode, errorMessage } = errorResponseSchema.parse(
					response.error,
				);
				const responseStatus = z.number().safeParse(response.error.status);
				if (responseStatus.success)
					span?.setAttribute("http.response.status_code", responseStatus.data);
				if (errorCode) span?.setAttribute("senly.daraja.error_code", errorCode);
				const registryCode =
					errorCode === undefined && response.error.status === 403
						? RATE_LIMITED_CODE
						: registryCodeFor(errorCode, errorMessage);
				const documentedFailure =
					response.error.status === 500 &&
					((errorCode === DUPLICATE_REQUEST_CODE &&
						registryCode === SERVICE_UNAVAILABLE_CODE) ||
						(errorCode === SUBSCRIBER_OR_MERCHANT_CODE &&
							(LOCKED_SUBSCRIBER_MESSAGE.test(errorMessage ?? "") ||
								registryCode === INVALID_CREDENTIALS_CODE)));
				throwCollectionError(
					registryCode ?? response.error.status,
					documentedFailure ? undefined : response.error.status,
					errorMessage,
				);
			}
			const parsed = schema.safeParse(response.data);
			if (!parsed.success) {
				throw new ApiError(
					`Daraja sent an unreadable response to ${path}.`,
					INVALID_RESPONSE_CODE,
					502,
					{
						type: "PROVIDER_ERROR",
						details: {
							path,
							issues: parsed.error.issues.map(
								(issue) =>
									`${issue.path.join(".") || "body"}: ${issue.message}`,
							),
						},
					},
				).forProvider(PROVIDER_ID);
			}
			const codes = responseCodesSchema.parse(parsed.data);
			if (codes.ResponseCode !== undefined)
				span?.setAttribute("senly.daraja.response_code", codes.ResponseCode);
			if (codes.ResultCode !== undefined)
				span?.setAttribute("senly.daraja.result_code", codes.ResultCode);
			return parsed.data;
		});

	function defineEndpoint<
		Request,
		Reply,
		Options extends CallOptions = CallOptions,
	>(definition: {
		path: string;
		request: z.ZodType<Request>;
		response: z.ZodType<Reply>;
		markUnsent?: true;
		app?: (input: Request, options: Options) => Application;
		payload(input: Request, app: Application): RequestPayload;
		check?: (reply: Reply) => void;
	}) {
		return async (request: Request, options: Options): Promise<Reply> => {
			const { signal } = options;
			let payload: RequestPayload;
			let app: Application;
			try {
				const input = definition.request.parse(request);
				app = definition.app?.(input, options) ?? "primary";
				payload = definition.payload(input, app);
			} catch (cause) {
				if (definition.markUnsent) config.markRequestNotSent(cause);
				throw cause;
			}
			const reply = await runWithSignal(signal, () =>
				send(definition.path, payload, definition.response, signal, app),
			);
			definition.check?.(reply);
			return reply;
		};
	}

	return defineEndpoint;
}
