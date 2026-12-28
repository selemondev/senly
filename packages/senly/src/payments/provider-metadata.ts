import * as z from "zod";

const providerMetadataSchema = z.record(z.string(), z.unknown()).catch({});

export const providerMetadataRecord = (intent: {
	provider_metadata?: unknown;
}) => providerMetadataSchema.parse(intent.provider_metadata ?? {});

export const providerCallbackIdField = (
	providerCallbackId: string | undefined,
) => (providerCallbackId ? { provider_callback_id: providerCallbackId } : {});
