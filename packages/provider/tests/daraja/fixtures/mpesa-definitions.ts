import {
	type PaymentErrorDefinition,
	paymentErrorDefinitionFor,
} from "@senly/errors";

import { MPESA_ERROR_SOURCE } from "../../../src/daraja/index.js";
import SERVED from "./mpesa-served-errors.json";

export const MPESA_DEFINITIONS: Readonly<
	Record<string, PaymentErrorDefinition>
> = Object.fromEntries(
	Object.keys(SERVED).map((code) => [
		code,
		paymentErrorDefinitionFor(code, MPESA_ERROR_SOURCE),
	]),
);
