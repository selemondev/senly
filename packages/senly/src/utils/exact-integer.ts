import { SenlyError } from "@senly/errors";
import * as z from "zod";

const integerCell = z.union([
	z.int(),
	z.bigint(),
	z.string().regex(/^-?\d+(?:\.0+)?$/),
]);

/** Reject fractional SQL decimals before Number can round them into integers. */
export const exactInteger = (value: unknown): number => {
	const result = integerCell.safeParse(value);
	if (result.success) {
		const amount = Number(result.data);
		if (Number.isSafeInteger(amount)) return amount;
	}
	throw new SenlyError("The integer cannot be represented exactly");
};
