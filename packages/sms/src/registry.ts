import { createHash } from "node:crypto";

import {
	isSupportedCountry,
	parsePhoneNumberFromString,
	type CountryCode,
} from "libphonenumber-js";
import { z } from "zod";

import type { SmsAdapter } from "./contract.js";
import type { StoredSms } from "./storage.js";

export const digest = (value: string) =>
	createHash("sha256").update(value).digest("hex");

const registration = z.object({
	id: z.string().regex(/^[a-z][a-z0-9-]*$/),
	key: z
		.string()
		.regex(/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/)
		.optional(),
	countries: z
		.array(z.string().refine(isSupportedCountry))
		.nonempty()
		.optional(),
	connect: z.function(),
});
const transportSchema = z.object({
	accountScope: z.string().trim().min(1),
	send: z.function(),
	verifyWebhook: z.function().optional(),
	getDelivery: z.function().optional(),
	reconcile: z.function().optional(),
});
function identify(provider: SmsAdapter) {
	return provider.key ? provider.id + ":" + provider.key : provider.id;
}
function validate(providers: readonly SmsAdapter[]) {
	if (!providers.length)
		throw new TypeError("Configure at least one SMS provider.");
	const names = new Set<string>();
	for (const [index, provider] of providers.entries()) {
		const parsed = registration.safeParse(provider);
		if (!parsed.success) {
			const field = parsed.error.issues[0]?.path[0];
			throw new TypeError(
				`Invalid SMS provider at index ${index}. Check ${String(field ?? "the registration")}.`,
			);
		}
		const name = identify(provider);
		if (names.has(name))
			throw new TypeError(
				`Duplicate SMS provider "${name}". Set a distinct key for each account.`,
			);
		names.add(name);
	}
}

class SmsRouteError extends RangeError {
	readonly code = "SMS_NO_ROUTE";
}

class SmsDestinationError extends TypeError {
	readonly code = "SMS_INVALID_DESTINATION";
}

function destination(to: string) {
	const phone = parsePhoneNumberFromString(to, { extract: false });
	if (!phone || phone.number !== to || !phone.isPossible())
		throw new SmsDestinationError(
			"Use a possible phone number in E.164 format.",
		);
	return phone.country;
}

function resolve<T extends { countries?: readonly CountryCode[] | undefined }>(
	providers: readonly T[],
	to: string,
) {
	const country = destination(to);
	const [first, ...rest] = providers.filter(
		({ countries }) => !countries || (country && countries.includes(country)),
	);
	if (!first)
		throw new SmsRouteError(
			country
				? `No SMS provider matches ${country}. Add that country or configure a fallback without a country list.`
				: "No SMS provider matches this destination. Configure a fallback without a country list.",
		);
	return { country, first, rest };
}

export function previewSmsRoute(
	providers: SmsAdapter | readonly SmsAdapter[],
	{ to }: { to: string },
) {
	const list: readonly SmsAdapter[] = Array.isArray(providers)
		? providers
		: [providers];
	validate(list);
	const { country, first, rest } = resolve(list, to);
	return { country, provider: identify(first), fallbacks: rest.map(identify) };
}

export function registry(
	baseURL: string,
	providers: readonly SmsAdapter[],
	retired: readonly SmsAdapter[],
) {
	if (!providers.length)
		throw new TypeError("Configure at least one active SMS provider.");
	validate([...providers, ...retired]);
	const base = URL.canParse(baseURL) ? new URL(baseURL) : null;
	if (
		!base ||
		/[?#]/.test(base.href) ||
		base.username ||
		base.password ||
		base.protocol !== "https:"
	)
		throw new TypeError(
			"Set an HTTPS baseURL without credentials, a query or a fragment for SMS status callbacks.",
		);
	const connect = (provider: SmsAdapter) => {
		const name = identify(provider);
		const callbackUrl =
			base.href.replace(/\/+$/, "") +
			"/sms/" +
			provider.id +
			(provider.key ? "/" + provider.key : "") +
			"/status";
		const transport = provider.connect({ callbackUrl });
		const parsed = transportSchema.safeParse(transport);
		if (!parsed.success)
			throw new TypeError(
				`SMS provider "${name}" returned an invalid ${String(parsed.error.issues[0]?.path[0] ?? "transport")}.`,
			);
		return {
			binding: { provider: name, accountScope: digest(transport.accountScope) },
			countries: provider.countries ? [...provider.countries] : undefined,
			transport,
			callbackUrl,
		};
	};
	const active = providers.map(connect);
	const connections = [...active, ...retired.map(connect)];
	const byName = new Map(connections.map((c) => [c.binding.provider, c]));
	const byUrl = new Map(connections.map((c) => [c.callbackUrl, c]));
	return {
		resolve: (to: string) => resolve(active, to),
		forRecord(row: StoredSms) {
			const connection = byName.get(row.provider);
			return connection?.binding.accountScope === row.accountScope
				? connection
				: undefined;
		},
		forCallback(url: URL) {
			return byUrl.get(url.origin + url.pathname);
		},
	};
}
export type Registry = ReturnType<typeof registry>;
export type Connection = ReturnType<Registry["resolve"]>["first"];
