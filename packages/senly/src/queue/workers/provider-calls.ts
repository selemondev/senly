import { TestClocksDisabledError } from "@senly/errors";

import { type ProviderCircuitBreakers } from "@/core/circuit-breaker";
import {
	PROVIDER_CALL_SETTINGS,
	type ProviderCallMethod,
} from "@/core/circuit-breaker/provider-call-policy";
import { stripPrefix } from "@/core/db/utils";
import { isSendStateUnreadable } from "@/core/payments/send-state";
import {
	DARAJA_NETWORK_ID,
	DARAJA_PROVIDER_ID,
	type DarajaAdapter,
	isDarajaRefusal,
} from "@/core/providers/daraja";
import { serializeProviderPayload } from "@/core/providers/provider-events";
import type { InternalAdapter } from "@/core/types/context";
import type { JsonValue } from "@/core/utils/metadata";

import { unrecoverableError } from "../bullmq";

export const storedProviderPayload = async (
	internalAdapter: Pick<InternalAdapter, "findProviderCallbackById">,
	providerCallbackId: string | undefined,
	summary: Record<string, JsonValue | undefined>,
) => {
	const stored = providerCallbackId
		? await internalAdapter.findProviderCallbackById(
				stripPrefix(providerCallbackId),
			)
		: null;
	return serializeProviderPayload(stored?.body ?? summary);
};

export type DarajaAdapterResolver = (
	testClockId: string | null,
) => DarajaAdapter | Promise<DarajaAdapter>;

export const resolveRowDarajaAdapter = async (
	darajaAdapterFor: DarajaAdapterResolver,
	testClockId: string | null,
): Promise<DarajaAdapter> => {
	try {
		return await darajaAdapterFor(testClockId);
	} catch (error) {
		if (!(error instanceof TestClocksDisabledError)) throw error;
		throw Object.assign(unrecoverableError(error.message), {
			errorCode: error.errorCode,
		});
	}
};

export const callDarajaThroughBreaker = <T>(
	breakers: ProviderCircuitBreakers,
	testClockId: string | null,
	method: ProviderCallMethod,
	call: (signal: AbortSignal) => Promise<T>,
): Promise<T> =>
	testClockId || !breakers.providers.has(DARAJA_PROVIDER_ID)
		? call(AbortSignal.timeout(PROVIDER_CALL_SETTINGS.timeoutMs[method]))
		: breakers.providers
				.calls(DARAJA_PROVIDER_ID)
				.callThroughBreaker(DARAJA_NETWORK_ID, method, call, isDarajaRefusal);

export const holdOnUnreadableSendState = async <TRun, THold>(
	run: () => Promise<TRun>,
	hold: () => Promise<THold>,
) => {
	try {
		return await run();
	} catch (error) {
		if (!isSendStateUnreadable(error)) throw error;
		await hold();
	}
};
