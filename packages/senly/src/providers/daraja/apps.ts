import { ENV } from "@senly/std-env";

export const DARAJA_APPS = ["primary", "b2c"] as const;

export type DarajaApp = (typeof DARAJA_APPS)[number];

const text = (value: string | undefined): string | undefined =>
	value?.trim() || undefined;

const hasOwnB2CApp = (): boolean =>
	text(ENV.DARAJA_B2C_CONSUMER_KEY) !== undefined;

const hasOwnB2CInitiator = (): boolean =>
	text(ENV.DARAJA_B2C_INITIATOR_NAME) !== undefined;

export const darajaTokenApp = (app: DarajaApp): DarajaApp =>
	app === "b2c" && hasOwnB2CApp() ? "b2c" : "primary";

export const darajaConsumerCredentials = (
	app: DarajaApp,
): { key: string | undefined; secret: string | undefined } =>
	app === "b2c" && hasOwnB2CApp()
		? {
				key: text(ENV.DARAJA_B2C_CONSUMER_KEY),
				secret: text(ENV.DARAJA_B2C_CONSUMER_SECRET),
			}
		: {
				key: text(ENV.DARAJA_CONSUMER_KEY),
				secret: text(ENV.DARAJA_CONSUMER_SECRET),
			};

export const darajaAppShortCode = (app: DarajaApp): string | undefined =>
	app === "b2c"
		? (text(ENV.DARAJA_B2C_SHORT_CODE) ?? text(ENV.DARAJA_BUSINESS_SHORT_CODE))
		: text(ENV.DARAJA_BUSINESS_SHORT_CODE);

export const darajaInitiatorName = (app: DarajaApp): string | undefined =>
	app === "b2c" && hasOwnB2CInitiator()
		? text(ENV.DARAJA_B2C_INITIATOR_NAME)
		: text(ENV.DARAJA_INITIATOR_NAME);

export const darajaCredentialSources = (
	app: DarajaApp,
): { securityCredential: string | undefined; password: string | undefined } =>
	app === "b2c" && hasOwnB2CInitiator()
		? {
				securityCredential: text(ENV.DARAJA_B2C_SECURITY_CREDENTIAL),
				password: text(ENV.DARAJA_B2C_INITIATOR_PASSWORD),
			}
		: {
				securityCredential: text(ENV.DARAJA_SECURITY_CREDENTIAL),
				password: text(ENV.DARAJA_INITIATOR_PASSWORD),
			};
