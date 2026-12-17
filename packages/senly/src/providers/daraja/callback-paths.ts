export const PAYMENT_INTENT_CALLBACK_PATH = "payment_intents/callback";
export const C2B_CONFIRMATION_PATH = "providers/daraja/c2b/confirmation";
export const C2B_VALIDATION_PATH = "providers/daraja/c2b/validation";

export const DARAJA_CALLBACK_PATHS = [
	PAYMENT_INTENT_CALLBACK_PATH,
	C2B_CONFIRMATION_PATH,
	C2B_VALIDATION_PATH,
] as const;
