import type { Currency, PaymentMethod } from "./contract";
import type { ConnectedProvider } from "./provider";

export interface IndexedOption {
	readonly registration: string;
	readonly label: string;
	readonly channel: readonly string[];
}

const anyQualifier = "*";

function overlapping(qualifier: string | undefined) {
	return qualifier === undefined ? [anyQualifier] : [qualifier, undefined];
}

class AmbiguousPaymentChannelError extends TypeError {
	readonly code = "AMBIGUOUS_PAYMENT_CHANNEL";
}

function reserve(
	owners: Map<string, string>,
	currency: Currency,
	method: PaymentMethod,
	owner: string,
) {
	const type = method.type.toLowerCase();
	const network = method.network?.toLowerCase();
	const asset = method.asset?.toLowerCase();
	for (const networkQualifier of overlapping(network)) {
		for (const assetQualifier of overlapping(asset)) {
			const existingOwner = owners.get(
				JSON.stringify([currency, type, networkQualifier, assetQualifier]),
			);
			if (existingOwner !== undefined) {
				throw new AmbiguousPaymentChannelError(
					`Ambiguous channel "${type}" for ${currency}. "${existingOwner}" and "${owner}" both cover it. Enable only one.`,
				);
			}
		}
	}
	for (const networkQualifier of [network, anyQualifier]) {
		for (const assetQualifier of [asset, anyQualifier]) {
			const key = JSON.stringify([
				currency,
				type,
				networkQualifier,
				assetQualifier,
			]);
			if (!owners.has(key)) owners.set(key, owner);
		}
	}
}

const empty: readonly IndexedOption[] = Object.freeze([]);

export function indexOptions(
	entries: readonly {
		provider: Pick<ConnectedProvider, "key" | "checkout" | "methods">;
		name: string;
	}[],
): (currency: Currency) => readonly IndexedOption[] {
	const owners = new Map<string, string>();
	const options = new Map<Currency, IndexedOption[]>();
	for (const { provider, name } of entries) {
		const registration = provider.key;
		const grouped = provider.checkout.experience === "provider";
		const groups = new Map<Currency, string[]>();
		for (const [id, method] of Object.entries(provider.methods)) {
			for (const currency of method.currencies) {
				reserve(owners, currency, method, `${registration}.${id}`);
				const group = groups.get(currency);
				if (group) {
					group.push(id);
					continue;
				}
				const channel = [id];
				if (grouped) groups.set(currency, channel);
				const list = options.get(currency) ?? [];
				list.push(
					Object.freeze({
						registration,
						label: grouped ? name : method.name,
						channel,
					}),
				);
				options.set(currency, list);
			}
		}
	}
	for (const list of options.values()) {
		for (const option of list) Object.freeze(option.channel);
		Object.freeze(list);
	}
	return (currency) => options.get(currency) ?? empty;
}
