import {
	MPESA_ERROR_SOURCE,
	type PaymentErrorDefinition,
	paymentErrorDefinitionFor,
} from "../../src/index.js";
import SERVED from "./mpesa-served-errors.json";

export const MPESA_DEFINITIONS: Readonly<
	Record<string, PaymentErrorDefinition>
> = Object.fromEntries(
	Object.keys(SERVED).map((code) => [
		code,
		paymentErrorDefinitionFor(code, MPESA_ERROR_SOURCE),
	]),
);
