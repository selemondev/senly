import { ProviderConfigError, type DefinedEnv } from "@senly/provider";
import { getEnvVar } from "@senly/std-env";
import { getCountries } from "libphonenumber-js";
import { z } from "zod";

import type { SmsAdapter, SmsTransport, SmsRoute } from "./contract.js";

type CredentialsExcluded = {
	readonly [
		field in `${string}${"Token" | "Secret" | "Password" | "Key"}`
	]?: never;
};

type Registration<Options> = (Options extends Record<string, never>
	? SmsRoute
	: Options & SmsRoute) &
	CredentialsExcluded;

export function defineSmsAdapter<
	Config extends object,
	Options extends z.ZodType<object, object>,
>(definition: {
	id: string;
	config: DefinedEnv<Config>;
	options: Options;
	create(context: {
		config: Config;
		options: z.output<Options>;
		callbackUrl: string;
	}): SmsTransport;
}) {
	const id = definition.id;
	if (!providerName.safeParse(id).success)
		throw new TypeError(
			"Use an SMS provider ID beginning with a lowercase letter and containing only lowercase letters, numbers or hyphens.",
		);
	return function register(input: Registration<z.input<Options>>): SmsAdapter {
		const { countries, key, ...fields } = input;
		if (key !== undefined && !accountKey.safeParse(key).success)
			throw new TypeError(
				"Use a lowercase SMS account key such as west or west-2. Start with a letter and separate words with a single hyphen.",
			);
		const prefix = id.toUpperCase().replaceAll("-", "_") + "_";
		const resolveName = (name: string) =>
			key === undefined
				? name
				: prefix +
					key.toUpperCase().replaceAll("-", "_") +
					"_" +
					(name.startsWith(prefix) ? name.slice(prefix.length) : name);
		const options = definition.options.parse(fields);
		const route =
			countries === undefined ? undefined : countryList.safeParse(countries);
		if (route && !route.success)
			throw new TypeError(
				'Set countries to a nonempty list of supported uppercase two-letter codes such as ["KE","UG"], or omit countries for all destinations.',
			);
		return Object.freeze({
			id,
			...(route && { countries: Object.freeze(route.data) }),
			...(key && { key }),
			connect({ callbackUrl }: { callbackUrl: string }) {
				const url = new URL(callbackUrl);
				if (
					url.protocol !== "https:" ||
					url.username ||
					url.password ||
					/[?#]/.test(url.href)
				)
					throw new TypeError(
						"Use a public HTTPS callback URL without credentials, query or fragment.",
					);
				const settings = definition.config.read((name) =>
					getEnvVar(resolveName(name)),
				);
				if (settings.missing.length)
					throw new Error(
						"Missing SMS provider environment variables: " +
							settings.missing.map(resolveName).join(", "),
					);
				let config: Config;
				try {
					config = settings.resolve();
				} catch (error) {
					if (!(error instanceof ProviderConfigError)) throw error;
					const { variable, fix } = error.invalidVariable;
					const name = resolveName(variable);
					throw new ProviderConfigError(
						name,
						name + ": " + fix.replaceAll(variable, name),
					);
				}
				return definition.create({ config, options, callbackUrl: url.href });
			},
		});
	};
}

const country = z.enum(getCountries());
const countryList = z.tuple([country]).rest(country);
const providerName = z.string().regex(/^[a-z][a-z0-9-]*$/);
const accountKey = z.string().regex(/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/);
