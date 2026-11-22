import type { DarajaInitiator, DarajaSettings } from "./settings";

export const DARAJA_APPS = ["primary", "b2c"] as const;

export type DarajaApp = (typeof DARAJA_APPS)[number];

export const darajaTokenApp = (
	settings: DarajaSettings,
	app: DarajaApp,
): DarajaApp =>
	app === "b2c" && settings.payout?.tokenApp === "b2c" ? "b2c" : "primary";

export const darajaConsumerCredentials = (
	settings: DarajaSettings,
	app: DarajaApp,
): { key: string; secret: string } =>
	darajaTokenApp(settings, app) === "b2c" && settings.payout !== undefined
		? {
				key: settings.payout.consumerKey,
				secret: settings.payout.consumerSecret,
			}
		: {
				key: settings.collect.consumerKey,
				secret: settings.collect.consumerSecret,
			};

export const darajaAppShortCode = (
	settings: DarajaSettings,
	app: DarajaApp,
): string =>
	app === "b2c"
		? (settings.payout?.shortCode ?? settings.collect.businessShortCode)
		: settings.collect.businessShortCode;

export const darajaInitiator = (
	settings: DarajaSettings,
	app: DarajaApp,
): DarajaInitiator | undefined =>
	app === "b2c" ? settings.payout?.initiator : settings.refund?.initiator;
