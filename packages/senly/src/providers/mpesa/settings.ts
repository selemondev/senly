import { mpesaOptions } from "@/core/providers/catalog";
import { readProviderEnvironment } from "@/core/providers/load";

export interface DarajaSettings {
	environment: "sandbox" | "production";
	consumerKey: string | undefined;
	consumerSecret: string | undefined;
	businessShortCode: string | undefined;
	passKey: string | undefined;
	initiatorName: string | undefined;
	securityCredential: string | undefined;
	initiatorPassword: string | undefined;
	b2cConsumerKey: string | undefined;
	b2cConsumerSecret: string | undefined;
	b2cShortCode: string | undefined;
	b2cInitiatorName: string | undefined;
	b2cSecurityCredential: string | undefined;
	b2cInitiatorPassword: string | undefined;
	pullNominatedNumber: string | undefined;
	pullLookbackHours: string | undefined;
	callbackTokenSecret: string | undefined;
	transactionType: "paybill" | "till";
	tillNumber: string | undefined;
	callbackSourceIps: readonly string[];
}

let installed: DarajaSettings | undefined;

// Trade-off: with no running instance (a CLI call or a direct unit call) each read takes a fresh snapshot instead of failing.
export const darajaSettings = (): DarajaSettings =>
	installed ?? mpesaOptions(readProviderEnvironment());

export const installDarajaSettings = (
	settings: DarajaSettings,
): (() => void) => {
	installed = settings;
	return () => {
		if (installed === settings) installed = undefined;
	};
};

export type DarajaOptions = (
	| { transactionType: "paybill" }
	| { transactionType: "till"; tillNumber: string }
) & { callbackSourceIps: readonly string[] };

export const darajaOptions = (): DarajaOptions => {
	const settings = darajaSettings();
	return settings.transactionType === "till" && settings.tillNumber
		? {
				transactionType: "till",
				tillNumber: settings.tillNumber,
				callbackSourceIps: settings.callbackSourceIps,
			}
		: {
				transactionType: "paybill",
				callbackSourceIps: settings.callbackSourceIps,
			};
};
