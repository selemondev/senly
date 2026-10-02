import * as z from "zod";

/** Query strings arrive as text, and `z.coerce.boolean()` reads "false" as true. */
export const queryBooleanSchema = z.union([
	z.boolean(),
	z.enum(["true", "false"]).transform((value) => value === "true"),
]);
