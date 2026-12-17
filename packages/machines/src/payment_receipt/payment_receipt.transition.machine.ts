import { defineLifecycle } from "../lifecycle";
import {
	type PaymentReceiptEvent,
	PaymentReceiptStatus,
	paymentReceiptMachine,
} from "./payment_receipt.machine";

export const paymentReceiptLifecycle = defineLifecycle<
	PaymentReceiptStatus,
	PaymentReceiptEvent
>({
	machine: paymentReceiptMachine,
	name: "payment receipt",
	subject: "a payment receipt",
	alsoCreatedIn: [
		PaymentReceiptStatus.HELD,
		PaymentReceiptStatus.IGNORED,
		PaymentReceiptStatus.SETTLED,
		PaymentReceiptStatus.UNMATCHED,
	],
});

export const transitionPaymentReceipt = paymentReceiptLifecycle.transition;

export const canTransitionPaymentReceipt = paymentReceiptLifecycle.can;
