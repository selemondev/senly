import type { ProviderEnvironment } from "./configuration/catalog";
import {
	LEGACY_SECRETS as DARAJA_LEGACY_SECRETS,
	catalogEntry as darajaCatalogEntry,
} from "./daraja/configuration/catalog";
import { providerSettings as paystackSettings } from "./paystack/catalog";
import {
	facilitatorEnvironment,
	STABLECOIN_CATALOG,
} from "./stablecoins/catalog";

export type {
	EnvironmentCondition,
	ProviderEnvironment,
} from "./configuration/catalog";

export const PROVIDER_CATALOG = Object.freeze([
	darajaCatalogEntry,
	...STABLECOIN_CATALOG,
]);

const facilitatorNames = new Set<string>(
	facilitatorEnvironment.variables.map(({ name }) => name),
);

const environment = <Key extends string>(
	entry: ProviderEnvironment<Key> & { key: string extends Key ? never : Key },
): ProviderEnvironment<Key> => entry;

export const PROVIDER_ENVIRONMENT = Object.freeze([
	...PROVIDER_CATALOG.map(({ key, name, variables, template }) =>
		environment({
			key,
			name,
			variables: variables.filter(
				(variable) => !facilitatorNames.has(variable.name),
			),
			template,
		}),
	),
	environment({
		key: paystackSettings.id,
		name: paystackSettings.name,
		variables: Object.values(paystackSettings.config),
	}),
	environment(facilitatorEnvironment),
]);

export const PROVIDER_SECRET_NAMES: ReadonlySet<string> = new Set([
	...DARAJA_LEGACY_SECRETS,
	...PROVIDER_ENVIRONMENT.flatMap(({ variables }) =>
		variables.flatMap(({ name, secret }) => (secret ? [name] : [])),
	),
]);

export {
	envText,
	resolveInstanceMode as darajaMode,
	getApiUrlOverride as darajaApiUrlOverride,
	usesLocalSandbox as darajaUsesLocalSandbox,
	getCallbackSourceIps as darajaCallbackSourceIps,
	COLLECT_GROUP as DARAJA_COLLECT_GROUP,
	REFUND_GROUP as DARAJA_REFUND_GROUP,
	PAYOUT_GROUP as DARAJA_PAYOUT_GROUP,
	CATALOG_NETWORK as DARAJA_CATALOG_NETWORK,
	LEGACY_SECRETS as DARAJA_LEGACY_SECRETS,
	catalogEntry as darajaCatalogEntry,
} from "./daraja/configuration/catalog";
