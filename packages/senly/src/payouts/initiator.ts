import {
	type DarajaApp,
	darajaCredentialSources,
	darajaInitiatorName,
} from "@/core/providers/daraja/apps";

export const isDarajaInitiatorConfigured = (app: DarajaApp): boolean => {
	const sources = darajaCredentialSources(app);
	return Boolean(
		darajaInitiatorName(app) &&
		(sources.securityCredential || sources.password),
	);
};
