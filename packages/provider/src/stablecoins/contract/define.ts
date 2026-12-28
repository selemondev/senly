import { SenlyError } from "@senly/errors";
import { type Currency, isCurrency } from "@senly/shared";

import type {
	ProviderAsset,
	ProviderDescription,
	ProviderNetwork,
	RefundsWithoutPort,
} from "./network";
import type {
	AdapterWith,
	InboundPort,
	InboundRoute,
	PaymentProviderAdapter,
	ProviderPortName,
	RefundPort,
} from "./ports";

export const refundSupport = (
	port: RefundPort | undefined,
	withoutPort: RefundsWithoutPort,
): ProviderDescription["refunds"] =>
	port === undefined ? withoutPort : "provider";

export const hasPort = <P extends ProviderPortName>(
	adapter: PaymentProviderAdapter,
	port: P,
): adapter is AdapterWith<P> => adapter[port] !== undefined;

export const defineInboundPort = <const Route extends string>(
	port: Omit<InboundPort, "routes"> & {
		routes: Record<Route, InboundRoute>;
	},
): InboundPort => port;

export const toSafeMinorUnits = (
	amount: bigint,
	asset: ProviderAsset,
): number => {
	if (amount % asset.step !== 0n) {
		throw new SenlyError(
			`Amount ${amount} is not a multiple of the ${asset.id} step ${asset.step}.`,
		);
	}
	if (amount < 0n || amount > BigInt(Number.MAX_SAFE_INTEGER)) {
		throw new SenlyError(
			`Amount ${amount} ${asset.id} is outside the safe integer range.`,
		);
	}
	return Number(amount);
};

export const toMajorUnitString = (
	amount: bigint,
	asset: ProviderAsset,
): string => {
	const negative = amount < 0n;
	const digits = (negative ? -amount : amount)
		.toString()
		.padStart(asset.decimals + 1, "0");
	const whole = digits.slice(0, digits.length - asset.decimals);
	const fraction = digits.slice(digits.length - asset.decimals);
	const value = asset.decimals === 0 ? whole : `${whole}.${fraction}`;
	return negative ? `-${value}` : value;
};

export const fromMinorUnits = (value: number, asset: ProviderAsset): bigint => {
	if (!Number.isSafeInteger(value)) {
		throw new SenlyError(
			`Amount ${value} ${asset.id} is not a whole number of minor units.`,
		);
	}
	return BigInt(value);
};

export const networkCurrency = (
	network: Pick<ProviderNetwork, "assets"> | undefined,
): Currency | null => {
	const units = new Set(network?.assets.map(({ unit }) => unit));
	const [unit] = units;
	return units.size === 1 && unit !== undefined && isCurrency(unit)
		? unit
		: null;
};
