import { ApiError } from "@senly/errors";

import { ProviderRegistry } from "@/core/payments/provider-registry";
import { inspectProviders, providerEnvironment } from "@/core/providers/load";
import { baseURLFromEnvironment, getBaseURL } from "@/core/utils/url";

import { createDarajaClient, type DarajaCallOptions } from "./client";
import { DARAJA_CALL_TIMEOUT_MS } from "./constant";
import { DARAJA_PROVIDER_ID } from "./provider-id";
import type { C2BRegisterUrlsResponse } from "./types";
import { configuredDarajaShortCode, resolveC2BUrls } from "./utils";

export { DARAJA_PROVIDER_ID };
export { stkCallbackReceiptNumber } from "@/core/payments/stk-receipt";

/** Thrown when the app has no public https address to register. */
export class PaybillUrlError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "PaybillUrlError";
	}
}

type PaybillAddressOptions = {
	baseURL?: string | undefined;
	basePath?: string | undefined;
};

export type PaybillResponseType = "Completed" | "Cancelled";

export type PaybillRegistration = {
	status: "registered" | "already_registered";
	short_code: string;
	response_type: PaybillResponseType;
	base_url: string;
	confirmation_url: string;
	validation_url: string;
	response_code: string | null;
	response_description: string | null;
};

type RegisterClient = {
	registerC2BUrls: (
		request: {
			response_type: PaybillResponseType;
			confirmation_url: string;
			validation_url: string;
		},
		options: DarajaCallOptions,
	) => Promise<C2BRegisterUrlsResponse>;
};

const DEFAULT_BASE_PATH = "/api/billing";

/** The app address the paybill URLs are built from: `baseURL` and `basePath`, or `SENLY_URL`; `null` when neither is set. */
export const paybillBaseURL = (options: PaybillAddressOptions): string | null =>
	getBaseURL(
		options.baseURL || baseURLFromEnvironment(providerEnvironment()),
		options.basePath || DEFAULT_BASE_PATH,
		undefined,
		false,
	) ?? null;

const publicHttpsBase = (options: PaybillAddressOptions) => {
	const base = paybillBaseURL(options);
	if (!base) {
		throw new PaybillUrlError(
			"Paybill registration needs the app's public address. Set baseURL in createSenly or SENLY_URL in the environment, such as https://shop.example.co.ke.",
		);
	}
	const { protocol, hostname } = new URL(base);
	if (
		protocol !== "https:" ||
		hostname === "localhost" ||
		hostname.endsWith(".localhost") ||
		hostname === "127.0.0.1"
	) {
		throw new PaybillUrlError(
			`Safaricom accepts only public https addresses, and the app's address is ${base}. Set baseURL in createSenly or SENLY_URL in the environment to the deployed address, such as https://shop.example.co.ke.`,
		);
	}
	return base;
};

/** Registers the C2B validation and confirmation URLs of the business short code with M-PESA and returns M-PESA's answer; an already registered pair returns `already_registered`. */
export const registerPaybillUrls = async (input: {
	options: PaybillAddressOptions;
	responseType: PaybillResponseType;
	client?: RegisterClient;
}): Promise<PaybillRegistration> => {
	const base = publicHttpsBase(input.options);
	const urls = resolveC2BUrls(base);
	if (!input.client) {
		const registry = new ProviderRegistry(
			await inspectProviders({ baseURL: input.options.baseURL ?? null }),
		);
		if (
			registry.activation?.providers.some(
				(provider) =>
					provider.adapterId === DARAJA_PROVIDER_ID &&
					provider.status !== "active",
			)
		) {
			throw registry.refusal(DARAJA_PROVIDER_ID, "operator");
		}
	}
	const client = input.client ?? createDarajaClient();
	const registration = {
		short_code: configuredDarajaShortCode(),
		response_type: input.responseType,
		base_url: base,
		confirmation_url: urls.confirmation_url,
		validation_url: urls.validation_url,
	};
	try {
		const answer = await client.registerC2BUrls(
			{
				response_type: input.responseType,
				confirmation_url: urls.confirmation_url,
				validation_url: urls.validation_url,
			},
			{ signal: AbortSignal.timeout(DARAJA_CALL_TIMEOUT_MS) },
		);
		return {
			status: "registered",
			...registration,
			response_code: answer.ResponseCode,
			response_description: answer.ResponseDescription,
		};
	} catch (error) {
		if (
			error instanceof ApiError &&
			error.errorCode === "urls_already_registered"
		) {
			return {
				status: "already_registered",
				...registration,
				response_code: null,
				response_description: null,
			};
		}
		throw error;
	}
};
