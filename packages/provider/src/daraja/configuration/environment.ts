import { env } from "../../configuration/fields";

const optionalSecret = (name: string) =>
	({ ...env.secret(name), optional: true }) as const;
export const b2cFields = {
	b2cConsumerKey: optionalSecret("DARAJA_B2C_CONSUMER_KEY"),
	b2cConsumerSecret: optionalSecret("DARAJA_B2C_CONSUMER_SECRET"),
	b2cShortCode: env.optional("DARAJA_B2C_SHORT_CODE"),
	b2cInitiatorName: optionalSecret("DARAJA_B2C_INITIATOR_NAME"),
	b2cInitiatorPassword: optionalSecret("DARAJA_B2C_INITIATOR_PASSWORD"),
	b2cSecurityCredential: optionalSecret("DARAJA_B2C_SECURITY_CREDENTIAL"),
};

export const templateFields = {
	apiUrl: env.optional("DARAJA_API_URL"),
	consumerKey: env.secret("DARAJA_CONSUMER_KEY"),
	consumerSecret: env.secret("DARAJA_CONSUMER_SECRET"),
	businessShortCode: env.required("DARAJA_BUSINESS_SHORT_CODE"),
	passKey: env.secret("DARAJA_PASS_KEY"),
	callbackTokenSecret: env.secret("DARAJA_CALLBACK_TOKEN_SECRET"),
	callbackSourceIps: env.optional("DARAJA_CALLBACK_SOURCE_IPS"),
	transactionType: env.optional("DARAJA_TRANSACTION_TYPE"),
	tillNumber: env.optional("DARAJA_TILL_NUMBER"),
	initiatorName: optionalSecret("DARAJA_INITIATOR_NAME"),
	initiatorPassword: optionalSecret("DARAJA_INITIATOR_PASSWORD"),
	securityCredential: optionalSecret("DARAJA_SECURITY_CREDENTIAL"),
	...b2cFields,
	c2bEnabled: env.optional("DARAJA_C2B_ENABLED"),
	c2bVerification: env.optional("DARAJA_C2B_VERIFICATION"),
};

export const configFields = {
	...templateFields,
	environment: env.optional("DARAJA_ENVIRONMENT"),
};
