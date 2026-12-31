import type {
	EnvironmentCondition,
	InvalidVariableCode,
	VariableIssue,
} from "./catalog";

export function fieldCondition(
	name: string,
	valid: (value: string) => boolean,
	errorMessage: string,
): EnvironmentCondition {
	return {
		accepts: (environment) => valid(environment[name]?.trim() ?? ""),
		errorMessage,
	};
}

export function receivingAddressIssue(variable: string) {
	if (variable.startsWith("SENLY_SOLANA_"))
		return `Set ${variable} to a Solana wallet address in Base58.`;
	if (variable.startsWith("SENLY_TRON_"))
		return `Set ${variable} to a Tron Base58 address starting with T.`;
	return `Set ${variable} to a valid EIP-55 checksummed receiving address; do not pass an all-lower-case address or a name.`;
}

const FIXES: Record<InvalidVariableCode, (variable: string) => string> = {
	PROVIDER_CONFIG_INVALID: (variable) =>
		`Check the value of ${variable} for this payment provider.`,
	DARAJA_ENVIRONMENT_UNKNOWN: (variable) =>
		`Set ${variable} to sandbox or production, or remove it to follow NODE_ENV.`,
	DARAJA_API_URL_INVALID: (variable) =>
		`Set ${variable} to a local sandbox origin such as http://127.0.0.1:8989 or remove it to use Safaricom.`,
	DARAJA_API_URL_LOCAL_IN_PRODUCTION: (variable) =>
		`Remove ${variable} before connecting to a production account.`,
	DARAJA_PRODUCTION_HOST_OUTSIDE_PRODUCTION: (variable) =>
		`Set NODE_ENV to production to use the production Daraja host, or set ${variable} to sandbox.`,
	DARAJA_SANDBOX_SHORT_CODE_IN_PRODUCTION: (variable) =>
		`Set ${variable} to the paybill or till number issued for the app, or set DARAJA_ENVIRONMENT to sandbox (or NODE_ENV to development) to use the sandbox.`,
	DARAJA_SANDBOX_PASS_KEY_IN_PRODUCTION: (variable) =>
		`Set ${variable} to the passkey issued for the app, or set DARAJA_ENVIRONMENT to sandbox (or NODE_ENV to development) to use the sandbox.`,
	CALLBACK_URL_NOT_HTTPS: (variable) =>
		`Set ${variable} to an HTTPS URL or enable the Cloudflare tunnel for local development in test mode.`,
	ASSETS_EMPTY: (variable) =>
		`Set ${variable} to the asset symbols to accept, or remove it to accept every asset of the network.`,
	ASSETS_ENTRY_EMPTY: (variable) => `Remove the empty entry from ${variable}.`,
	ASSETS_DUPLICATE: (variable) => `List each symbol in ${variable} once.`,
	ASSETS_UNKNOWN: (variable) =>
		`List in ${variable} only symbols the network issues.`,
	DARAJA_TRANSACTION_TYPE_UNKNOWN: (variable) =>
		`Set ${variable} to paybill or till, or remove it to send prompts to the business short code.`,
	DARAJA_TILL_NUMBER_INVALID: (variable) =>
		`Set ${variable} to the 5 to 10 digit till number of the M-PESA Buy Goods account, or set DARAJA_TRANSACTION_TYPE to paybill.`,
	DARAJA_CALLBACK_SOURCE_IPS_INVALID: (variable) =>
		`Set ${variable} to at most 50 comma-separated IPv4 addresses, each four numbers from 0 to 255 separated by dots, such as 196.201.214.210.`,
	STABLECOIN_ASSET_NOT_ISSUED_ON_NETWORK: (variable) =>
		`Remove the asset symbol from ${variable} that is not issued on this network.`,
	STABLECOIN_RECEIVING_ADDRESS_INVALID: receivingAddressIssue,
	STABLECOIN_API_KEY_INVALID: (variable) =>
		`Set ${variable} to a single API key without spaces or line breaks.`,
	STABLECOIN_RPC_URL_INVALID: (variable) =>
		variable.endsWith("_RPC_URLS")
			? `Set ${variable} to distinct http:// or https:// RPC URLs without embedded credentials, separated by commas.`
			: `Set ${variable} to a distinct http:// or https:// base URL without credentials, query or fragment.`,
	STABLECOIN_RPC_URL_PUBLIC: (variable) =>
		`Replace the shared public RPC host in ${variable} with a dedicated merchant RPC endpoint.`,
	STABLECOIN_REFUND_SOURCES_INVALID: (variable) =>
		`Set ${variable} to comma-separated EIP-55 checksummed addresses the merchant sends refunds from, or remove it.`,
	X402_FACILITATOR_URL_INVALID: (variable) =>
		`Set ${variable} to the facilitator's base URL, such as https://facilitator.example.com, with no user name, password, query or fragment. Put an access token in SENLY_X402_FACILITATOR_TOKEN.`,
	X402_FACILITATOR_URL_NOT_HTTPS: (variable) =>
		`Set ${variable} to an https:// URL. A live instance or NODE_ENV production accepts only an https facilitator.`,
	X402_FACILITATOR_TOKEN_INVALID: (variable) =>
		`Set ${variable} to the facilitator token exactly as issued: printable ASCII with no spaces, line breaks, smart quotes or invisible characters.`,
};

export const invalidVariable = (
	variable: string,
	code: InvalidVariableCode,
): VariableIssue => ({
	type: "invalid_variable",
	variable,
	code,
	fix: FIXES[code](variable),
});
