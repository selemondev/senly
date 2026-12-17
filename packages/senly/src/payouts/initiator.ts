import { type DarajaApp, darajaInitiator } from "@/core/providers/daraja/apps";
import { darajaSettings } from "@/core/providers/daraja/settings";

export const isDarajaInitiatorConfigured = (app: DarajaApp): boolean => {
	const settings = darajaSettings();
	return settings !== null && darajaInitiator(settings, app) !== undefined;
};
