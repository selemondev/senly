import * as z from "zod";

const referenceMetadataSchema = z.object({
	hideFromReference: z.literal(true),
});

export const isHiddenFromReference = (metadata: unknown): boolean =>
	referenceMetadataSchema.safeParse(metadata).success;
