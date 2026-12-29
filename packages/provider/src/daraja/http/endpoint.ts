import {
	ApiError,
	type PaymentErrorDefinition,
	providerPaymentError,
} from "@senly/errors";
import type { ErrorGuidance } from "@senly/errors/types";
import type { Status } from "better-call";
import * as z from "zod";

import { darajaApiErrors, MPESA_ERROR_SOURCE } from "../errors";
import {
	DARAJA_PROVIDER_ID,
	type DarajaApp,
	type DarajaSettings,
} from "../protocol";

export const DARAJA_CALL_TIMEOUT_MS = 30_000;
export const DARAJA_INVALID_RESPONSE_CODE =
	darajaApiErrors.invalidResponse().code;

const guidanceOf = (definition: PaymentErrorDefinition): ErrorGuidance => ({
	action: definition.action,
	agent: definition.agent,
});

export const DarajaProviderError = (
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
	refusal.guidance = guidanceOf(definition);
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
	refusal.guidance = guidanceOf(definition);
	throw refusal;
};

const darajaErrorBodySchema = z.object({
	errorCode: z.string().trim().min(1).optional().catch(undefined),
	errorMessage: z.string().trim().min(1).optional().catch(undefined),
});

const darajaCodesSchema = z.object({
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

export interface DarajaCallOptions {
	signal: AbortSignal;
}

type DarajaPayload = Readonly<Record<string, string | number | undefined>>;

const untilAborted = <T>(work: Promise<T>, signal: AbortSignal): Promise<T> => {
	if (signal.aborted) return Promise.reject(signal.reason);
	const { promise, resolve, reject } = Promise.withResolvers<T>();
	const onAbort = () => reject(signal.reason);
	signal.addEventListener("abort", onAbort, { once: true });
	work.then(resolve, reject);
	return promise.finally(() => signal.removeEventListener("abort", onAbort));
};

export type DarajaFetchResponse = {
	data: unknown;
	error: { status: number } | null;
};

export interface DarajaRequest {
	path: string;
	app: DarajaApp;
	body: string;
	signal: AbortSignal;
	callDeadline: number;
}
interface RequestSpan {
	setAttribute(key: string, value: string | number): void;
}
export interface DarajaClientOptions {
	settings(): DarajaSettings;
	callbackURL(): string;
	publicBaseURL(): string | undefined;
	request(input: DarajaRequest): Promise<DarajaFetchResponse>;
	markRequestNotSent(cause: unknown): void;
	now(): Date;
	trace?<T>(path: string, run: (span?: RequestSpan) => Promise<T>): Promise<T>;
}

export function bindEndpoints(config: DarajaClientOptions) {
	const trace = config.trace ?? ((_, run) => run());
	const send = <Schema extends z.ZodType>(
		path: string,
		payload: DarajaPayload,
		schema: Schema,
		signal: AbortSignal,
		app: DarajaApp,
	): Promise<z.output<Schema>> =>
		trace(path, async (span) => {
			const callDeadline =
				config.now().getTime() + DARAJA_CALL_TIMEOUT_MS - 2_000;
			const response = await config.request({
				app,
				path,
				body: JSON.stringify(payload),
				signal: AbortSignal.any([
					signal,
					AbortSignal.timeout(DARAJA_CALL_TIMEOUT_MS),
				]),
				callDeadline,
			});
			if (response.error) {
				const { errorCode, errorMessage } = darajaErrorBodySchema.parse(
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
				const lockedSubscriber =
					errorCode === SUBSCRIBER_OR_MERCHANT_CODE &&
					LOCKED_SUBSCRIBER_MESSAGE.test(errorMessage ?? "");
				DarajaProviderError(
					registryCode ?? response.error.status ?? "500.003.1001",
					registryCode === errorCode && !lockedSubscriber
						? response.error.status
						: undefined,
					errorMessage,
				);
			}
			const parsed = schema.safeParse(response.data);
			if (!parsed.success) {
				throw new ApiError(
					`Daraja sent an unreadable response to ${path}.`,
					DARAJA_INVALID_RESPONSE_CODE,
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
				).forProvider(DARAJA_PROVIDER_ID);
			}
			const codes = darajaCodesSchema.parse(parsed.data);
			if (codes.ResponseCode !== undefined)
				span?.setAttribute("senly.daraja.response_code", codes.ResponseCode);
			if (codes.ResultCode !== undefined)
				span?.setAttribute("senly.daraja.result_code", codes.ResultCode);
			return parsed.data;
		});

	function defineEndpoint<
		Request,
		Reply,
		Options extends DarajaCallOptions = DarajaCallOptions,
	>(definition: {
		path: string;
		request: z.ZodType<Request>;
		response: z.ZodType<Reply>;
		markUnsent?: true;
		app?: (input: Request, options: Options) => DarajaApp;
		payload(input: Request, app: DarajaApp): DarajaPayload;
		check?: (reply: Reply) => void;
	}) {
		return async (request: Request, options: Options): Promise<Reply> => {
			const { signal } = options;
			let payload: DarajaPayload;
			let app: DarajaApp;
			try {
				const input = definition.request.parse(request);
				app = definition.app?.(input, options) ?? "primary";
				payload = definition.payload(input, app);
			} catch (cause) {
				if (definition.markUnsent) config.markRequestNotSent(cause);
				throw cause;
			}
			signal.throwIfAborted();
			const reply = await untilAborted(
				send(definition.path, payload, definition.response, signal, app),
				signal,
			);
			definition.check?.(reply);
			return reply;
		};
	}

	return defineEndpoint;
}
