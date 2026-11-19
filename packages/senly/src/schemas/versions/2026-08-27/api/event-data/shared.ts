import * as z from "zod";

export const previousAttributesSchema = z.record(z.string(), z.unknown());

export const deletedSchema = <T extends string>(object: T) =>
	z.object({
		id: z.string(),
		object: z.literal(object),
		deleted: z.literal(true),
	});
