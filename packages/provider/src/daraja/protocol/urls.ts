import {
	C2B_CONFIRMATION_PATH,
	C2B_VALIDATION_PATH,
	PAYMENT_INTENT_CALLBACK_PATH,
} from "./callback-paths";

export const resolveDarajaPathUrl = (
	path: string,
	baseUrl?: string,
	explicitUrl?: string,
) => {
	if (explicitUrl) {
		return explicitUrl;
	}

	if (baseUrl) {
		return new URL(
			path,
			baseUrl.endsWith("/") ? baseUrl : `${baseUrl}/`,
		).toString();
	}

	throw new Error(
		`Unable to resolve Daraja callback URL for '${path}'. Set baseURL in createSenly, the explicit URL, or SENLY_URL.`,
	);
};

export const resolveC2BUrls = (
	baseUrl?: string,
	input?: {
		confirmation_url?: string;
		validation_url?: string;
	},
) => {
	return {
		confirmation_url: resolveDarajaPathUrl(
			C2B_CONFIRMATION_PATH,
			baseUrl,
			input?.confirmation_url,
		),
		validation_url: resolveDarajaPathUrl(
			C2B_VALIDATION_PATH,
			baseUrl,
			input?.validation_url,
		),
	};
};

export const resolveTransactionStatusUrls = (
	baseUrl?: string,
	input?: {
		result_url?: string;
		timeout_url?: string;
	},
) => {
	return {
		result_url: resolveDarajaPathUrl(
			PAYMENT_INTENT_CALLBACK_PATH,
			baseUrl,
			input?.result_url,
		),
		timeout_url: resolveDarajaPathUrl(
			PAYMENT_INTENT_CALLBACK_PATH,
			baseUrl,
			input?.timeout_url,
		),
	};
};

export const resolveReversalUrls = resolveTransactionStatusUrls;
