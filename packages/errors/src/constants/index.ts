import { PaymentProviders } from "@senly/shared";

import { DARAJA_ERROR_REGISTRY } from "../providers/daraja/registry";

export const ERROR_REGISTRY = {
	[PaymentProviders.DARAJA]: DARAJA_ERROR_REGISTRY,
} as const;
