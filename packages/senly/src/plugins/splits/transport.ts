import { SenlyError } from "@senly/errors";
import type { SplitPayoutTransport } from "@senly/provider";

import type { SenlyPluginContext } from "@/core/plugins/types";

import type { SplitDestination } from "./types";

export const SPLIT_MOBILE_MONEY_RESULT_PATH =
	"/splits/callbacks/mobile-money/result";
export const SPLIT_MOBILE_MONEY_TIMEOUT_PATH =
	"/splits/callbacks/mobile-money/timeout";

export type {
	SplitPayoutBalance,
	SendSplitPayoutInput,
	SendSplitPayoutAck,
	ClassifiedSendFailure,
	ParsedSplitPayoutCallback,
	ParsedSplitPayoutTimeout,
	QuerySplitPayoutStatusInput,
	SplitPayoutTransport,
} from "@senly/provider";

export const resolveSplitPayoutTransport = (
	destinationType: SplitDestination["type"],
	ctx: SenlyPluginContext,
): SplitPayoutTransport => {
	const factories = ctx.splitPayouts;
	const factory = factories?.[0];
	if (!factory || factories.length !== 1) {
		throw new SenlyError(
			`Configure exactly one split payout provider for '${destinationType}'.`,
		);
	}
	const redis = ctx.options.redis;
	return factory({
		resultCallbackPath: SPLIT_MOBILE_MONEY_RESULT_PATH,
		timeoutCallbackPath: SPLIT_MOBILE_MONEY_TIMEOUT_PATH,
		cache: redis && {
			get: (key) => redis.get<string>("plugin:splits:" + key),
			set: (key, value, ttl) => redis.set("plugin:splits:" + key, value, ttl),
		},
	});
};
