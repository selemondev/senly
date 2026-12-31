import * as z from "zod";
export const outcomeUnknownResolution = {
	action: "reconcile",
	safe_to_retry: false,
	instructions:
		"Do not initiate another operation. Reconcile the existing provider request before retrying.",
} as const;

export const outcomeUnknownMetadata = {
	initiation_outcome: "unknown",
	resolution: outcomeUnknownResolution,
} as const;

const initiationOutcomeSchema = z.object({
	initiation_outcome: z.string().optional().catch(undefined),
});

export const isInitiationOutcomeUnknown = (providerMetadata: unknown) =>
	initiationOutcomeSchema.safeParse(providerMetadata).data
		?.initiation_outcome === "unknown";
