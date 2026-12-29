export const REDACTED = "[redacted]";

export const normalizeRedactionKey = (key: string) =>
	key.toLowerCase().replace(/[^a-z0-9]/g, "");

const normalizedSet = (keys: readonly string[]) =>
	new Set(keys.map(normalizeRedactionKey));

export const SECRET_KEYS = normalizedSet([
	"authorization",
	"cookie",
	"set-cookie",
	"password",
	"secret",
	"token",
	"api_key",
	"access_token",
	"refresh_token",
	"security_credential",
	"signature",
	"x-signature",
	"x-daraja-signature",
	"verif-hash",
	"webhook_secret",
]);

export const PHONE_KEYS = normalizedSet([
	"PhoneNumber",
	"MSISDN",
	"phone",
	"normalized_msisdn",
]);

export const PAYER_IDENTIFIER_KEYS = normalizedSet([
	"payer_identifier",
	"recipient_identifier",
	"payer_address",
	"claimed_payer",
]);

export const NAME_KEYS = normalizedSet([
	"FirstName",
	"MiddleName",
	"LastName",
	"DebitPartyName",
	"CreditPartyName",
	"ReceiverPartyPublicName",
	"CreditPartyPublicName",
	"DebitPartyPublicName",
]);
