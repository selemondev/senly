import type { PopupAction } from "./contract";
import { isText } from "./validation";

export type { PaymentAction, PopupAction } from "./contract";

export interface CheckoutClient<Id extends string = string> {
	readonly id: Id;
	open(action: PopupAction, signal: AbortSignal): Promise<void>;
}

/** Binds a provider's optional browser SDK to popup actions. */
export function defineCheckoutClient<const Id extends string>(
	client: CheckoutClient<Id>,
): CheckoutClient<Id> {
	return Object.freeze({
		id: client.id,
		async open(action: PopupAction, signal: AbortSignal) {
			signal.throwIfAborted();
			if (action.type !== "popup" || !isText(action.accessCode))
				throw new TypeError("Expected a popup access code.");
			await client.open(
				{ type: "popup", accessCode: action.accessCode },
				signal,
			);
		},
	});
}
