import { ApiError } from "@senly/errors";
import { trimTrailing } from "@senly/shared";
import { getEnvVar } from "@senly/std-env";

import { readConfig } from "../../configuration/fields";
import type {
	PaymentProvider,
	ProviderMode,
	TransferProvider,
} from "../../index";
import { callbackBase, type ProviderRegistry } from "../../registry";
import { DARAJA_CALL_TIMEOUT_MS } from "../client";
import {
	darajaConfig,
	openDarajaClient,
	requiresHttps,
} from "../http/connection";
import { DARAJA_PROVIDER_ID, localSandboxUrl } from "../protocol";

export class PaybillUrlError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "PaybillUrlError";
	}
}
type PaybillAddressOptions = { baseURL?: string; basePath?: string };
export type PaybillResponseType = "Completed" | "Cancelled";
export type PaybillRegistration = {
	short_code: string;
	response_type: PaybillResponseType;
	base_url: string;
	confirmation_url: string;
	validation_url: string;
} & (
	| {
			status: "registered";
			response_code: string;
			response_description: string;
	  }
	| {
			status: "already_registered";
			response_code: null;
			response_description: null;
	  }
);

export function paybillBaseURL(options: PaybillAddressOptions): string | null {
	const source =
		options.baseURL ||
		[
			"SENLY_URL",
			"NEXT_PUBLIC_SENLY_URL",
			"PUBLIC_SENLY_URL",
			"NUXT_PUBLIC_SENLY_URL",
			"BASE_URL",
		]
			.map((name) => getEnvVar(name))
			.find((value) => value && value !== "/");
	if (!source) return null;
	const url = URL.parse(source);
	if (
		!url ||
		url.username ||
		url.password ||
		url.search ||
		url.hash ||
		!/^https?:\/\//i.test(source)
	)
		return null;
	const path =
		url.pathname !== "/" ? url.pathname : options.basePath || "/api/billing";
	return url.origin + "/" + trimTrailing(path.replace(/^\/+/, ""), "/");
}

function publicBase(base: string, mode: ProviderMode) {
	const url = base && URL.parse(base);
	if (
		url &&
		mode === "test" &&
		!requiresHttps(getEnvVar) &&
		localSandboxUrl(url.origin)
	)
		return base;
	if (
		!url ||
		url.protocol !== "https:" ||
		!/^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z][a-z0-9-]+$/i.test(
			url.hostname,
		) ||
		/\.(?:localhost|local|internal|lan|home|arpa)$/i.test(url.hostname) ||
		url.search ||
		url.hash
	)
		throw new PaybillUrlError(
			"Set a public HTTPS baseURL or SENLY_URL for your paybill callbacks.",
		);
	return base;
}

export async function registerPaybillUrls({
	options,
	callbacks,
	responseType,
}: {
	callbacks?: readonly Pick<
		ProviderRegistry["callbacks"][number],
		"registration" | "name" | "url" | "method"
	>[];
	options: PaybillAddressOptions & {
		mode?: ProviderMode;
		providers?: Readonly<Record<string, PaymentProvider | TransferProvider>>;
	};
	responseType: PaybillResponseType;
}): Promise<PaybillRegistration> {
	const registrations = Object.entries(options.providers ?? {}).filter(
		([, provider]) => provider.id === DARAJA_PROVIDER_ID,
	);
	const entry = registrations[0];
	if (!entry || registrations.length !== 1 || "type" in entry[1])
		throw new PaybillUrlError(
			"Configure one Daraja provider before registering a paybill.",
		);
	const [key, provider] = entry;
	const mode = options.mode ?? "test";
	const base = paybillBaseURL(options);
	if (!base)
		throw new PaybillUrlError(
			"Set a billing address before registering a paybill.",
		);
	const active = callbacks?.filter(
		(route) => route.registration === key && route.method === "POST",
	);
	const confirmation = active?.find(
		(route) => route.name === "c2bConfirmation",
	);
	const publicOrigin =
		mode === "test" && confirmation
			? URL.parse(confirmation.url)?.origin
			: undefined;
	const billing = new URL(base);
	const publicURL = publicBase(
		(publicOrigin ?? billing.origin) + trimTrailing(billing.pathname, "/"),
		mode,
	);
	const scoped = callbackBase({ baseURL: publicURL, mode });
	const values = new Map(
		Object.values(darajaConfig).map((field) => [
			field.name,
			getEnvVar(field.name),
		]),
	);
	const readEnv = (name: string) => values.get(name);
	if (readEnv(darajaConfig.c2bEnabled.name)?.trim() !== "true")
		throw new PaybillUrlError(
			"Enable paybill callbacks with DARAJA_C2B_ENABLED=true before registration.",
		);
	const config = readConfig(darajaConfig, readEnv).resolve();
	const bound = await provider.connect({ key, baseURL: scoped, mode, readEnv });
	try {
		const { client, account } = openDarajaClient(config, mode, new URL(scoped));
		const callback = (
			name: "c2bValidation" | "c2bConfirmation",
			type: "validation" | "event",
			path: string,
		) => {
			const route = bound.callbacks.find((item) => item.name === name);
			if (
				bound.account !== account ||
				bound.mode !== mode ||
				bound.key !== key ||
				!route ||
				route.method !== "POST" ||
				route.type !== type ||
				route.url !== scoped + "/providers/" + key + path ||
				(active &&
					!active.some((item) => item.name === name && item.url === route.url))
			)
				throw new PaybillUrlError(
					"Check the active Daraja registration and paybill callback URLs.",
				);
			return route.url;
		};
		const registration = {
			short_code: account,
			response_type: responseType,
			base_url: base,
			confirmation_url: callback(
				"c2bConfirmation",
				"event",
				"/c2b/confirmation",
			),
			validation_url: callback(
				"c2bValidation",
				"validation",
				"/c2b/validation",
			),
		};
		try {
			const answer = await client.registerC2BUrls(
				{
					response_type: responseType,
					validation_url: registration.validation_url,
					confirmation_url: registration.confirmation_url,
				},
				{ signal: AbortSignal.timeout(DARAJA_CALL_TIMEOUT_MS) },
			);
			if (answer.ResponseCode !== "0")
				throw new Error("Daraja did not accept the paybill callback URLs.");
			return {
				...registration,
				status: "registered",
				response_code: answer.ResponseCode,
				response_description: answer.ResponseDescription,
			};
		} catch (error) {
			if (
				error instanceof ApiError &&
				error.errorCode === "urls_already_registered"
			)
				return {
					...registration,
					status: "already_registered",
					response_code: null,
					response_description: null,
				};
			throw error;
		}
	} finally {
		await bound.shutdown?.();
	}
}
