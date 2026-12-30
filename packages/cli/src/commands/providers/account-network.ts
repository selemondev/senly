import {
	providerAccountKeys,
	providersByKey,
	type PaymentProvider,
	type ProviderMode,
	type ProviderRegistrations,
} from "@senly/provider";
import { PROVIDER_CATALOG } from "@senly/provider/catalog";
import type {
	CatalogEntry,
	CatalogNetwork,
	EnvSnapshot,
} from "@senly/provider/transfer-contract";

import { CliError } from "../../core/errors";

interface AccountNetwork {
	registration: string;
	provider: string;
	pinKeys: readonly string[];
	networkId: string;
	slug: string;
	networkName: string;
	canonicalAccount?: CatalogNetwork["canonicalAccount"];
	account(): string;
}

function catalogNetworks(
	entry: CatalogEntry,
	env: EnvSnapshot,
	baseURL: string | null,
): AccountNetwork[] {
	return entry.networks.flatMap((network) => {
		const variable = network.receivingAccountVariable;
		if (!variable) return [];
		return [
			{
				registration: entry.key,
				provider: entry.adapterId,
				pinKeys: [entry.adapterId],
				networkId: network.id,
				slug: network.slug,
				networkName: network.name,
				canonicalAccount: network.canonicalAccount,
				account() {
					const address = env[variable]?.trim();
					if (!address)
						throw new CliError({
							reason: "invalid_arguments",
							message: `${variable} is not set in the environment.`,
							why: "Set the new receiving account in the environment before accepting it.",
							data: { variable },
						});
					for (const issue of network.validate(env, { baseURL })) {
						if (
							issue.type === "invalid_variable" &&
							issue.variable === variable
						)
							throw new CliError({
								reason: "invalid_arguments",
								message: `${variable} is invalid (${issue.code}).`,
								why: issue.fix,
								data: { variable, code: issue.code },
							});
					}
					return address;
				},
			},
		];
	});
}

function paymentNetworks(
	registration: string,
	definition: PaymentProvider,
	env: EnvSnapshot,
	mode: ProviderMode,
): AccountNetwork[] {
	if (definition.testClockOnly) return [];
	const unique = new Map<string, AccountNetwork>();
	for (const [id, method] of Object.entries(definition.methods)) {
		const network = method.network ?? id;
		unique.set(network, {
			registration,
			provider: registration,
			pinKeys: providerAccountKeys(registration, definition.id),
			networkId: network,
			slug: network,
			networkName: method.name,
			account() {
				if (
					registration.length > 50 ||
					definition.id.length > 50 ||
					network.length > 64
				)
					throw new CliError({
						reason: "invalid_config",
						message:
							"The provider registration or network exceeds the storage limit.",
					});
				if (!definition.receivingAccount)
					throw new CliError({
						reason: "invalid_config",
						message: `The provider registered as ${registration} does not expose a receiving account.`,
					});
				try {
					const account = definition.receivingAccount(
						(name) => env[name],
						mode,
					);
					if (account && account.trim() === account && account.length <= 128)
						return account;
				} catch {
					throw new CliError({
						reason: "invalid_config",
						message: `Check the provider settings for ${registration} with providers status.`,
					});
				}
				throw new CliError({
					reason: "invalid_config",
					message: `The receiving account for ${registration} is invalid.`,
				});
			},
		});
	}
	return [...unique.values()];
}

export function resolveAccountNetwork(input: {
	slug: string;
	registration?: string;
	providers?: ProviderRegistrations;
	mode?: ProviderMode;
	baseURL: string | null;
	env: EnvSnapshot;
}) {
	const { env, baseURL, providers, registration } = input;
	const networks =
		providers === undefined
			? PROVIDER_CATALOG.flatMap((entry) =>
					catalogNetworks(entry, env, baseURL),
				)
			: Object.entries(providersByKey(providers)).flatMap(
					([key, definition]) =>
						"type" in definition
							? catalogNetworks(definition.catalog(), env, baseURL)
							: paymentNetworks(key, definition, env, input.mode ?? "test"),
				);
	const needle = input.slug.trim().toLowerCase();
	const matches = networks.filter(
		(network) =>
			(registration === undefined || registration === network.registration) &&
			(network.slug.toLowerCase() === needle ||
				network.networkId.toLowerCase() === needle),
	);
	const [selected] = matches;
	if (!selected) {
		const known = networks.map(
			(network) => `${network.slug} --registration ${network.registration}`,
		);
		throw new CliError({
			reason: "invalid_arguments",
			message: `Unknown provider network slug '${input.slug}' for the selected registration.`,
			rows: [["Known networks", known.join(", ")]],
			data: { slug: input.slug, known },
		});
	}
	if (matches.length > 1)
		throw new CliError({
			reason: "invalid_arguments",
			message: `Several registrations use ${input.slug}. Select one with --registration.`,
			rows: [
				["Registrations", matches.map((item) => item.registration).join(", ")],
			],
		});
	const shared = new Set(
		networks
			.filter(
				(network) =>
					network !== selected && network.networkId === selected.networkId,
			)
			.flatMap((network) => network.pinKeys),
	);
	return { ...selected, shared, registered: providers !== undefined };
}
