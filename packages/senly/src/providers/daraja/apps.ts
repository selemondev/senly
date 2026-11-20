import { darajaSettings } from "./settings";

export const DARAJA_APPS = ["primary", "b2c"] as const;

export type DarajaApp = (typeof DARAJA_APPS)[number];

const hasOwnB2CApp = (): boolean =>
	darajaSettings().b2cConsumerKey !== undefined;

const hasOwnB2CInitiator = (): boolean =>
	darajaSettings().b2cInitiatorName !== undefined;

export const darajaTokenApp = (app: DarajaApp): DarajaApp =>
	app === "b2c" && hasOwnB2CApp() ? "b2c" : "primary";

export const darajaConsumerCredentials = (
	app: DarajaApp,
): { key: string | undefined; secret: string | undefined } => {
	const settings = darajaSettings();
	return app === "b2c" && hasOwnB2CApp()
		? { key: settings.b2cConsumerKey, secret: settings.b2cConsumerSecret }
		: { key: settings.consumerKey, secret: settings.consumerSecret };
};

export const darajaAppShortCode = (app: DarajaApp): string | undefined => {
	const settings = darajaSettings();
	return app === "b2c"
		? (settings.b2cShortCode ?? settings.businessShortCode)
		: settings.businessShortCode;
};

export const darajaInitiatorName = (app: DarajaApp): string | undefined =>
	app === "b2c" && hasOwnB2CInitiator()
		? darajaSettings().b2cInitiatorName
		: darajaSettings().initiatorName;

export const darajaCredentialSources = (
	app: DarajaApp,
): { securityCredential: string | undefined; password: string | undefined } => {
	const settings = darajaSettings();
	return app === "b2c" && hasOwnB2CInitiator()
		? {
				securityCredential: settings.b2cSecurityCredential,
				password: settings.b2cInitiatorPassword,
			}
		: {
				securityCredential: settings.securityCredential,
				password: settings.initiatorPassword,
			};
};
