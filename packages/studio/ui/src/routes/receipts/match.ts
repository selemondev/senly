import type { ReceiptSummary } from "../../../../src/lanes/domain/contract";

export type ReceiptMatchExplanation = {
	headline: string;
	tried: string | null;
};

type MatchInput = Pick<
	ReceiptSummary,
	| "match"
	| "matchReason"
	| "accountReference"
	| "invoiceNumber"
	| "invoiceId"
	| "paymentIntentId"
	| "customerName"
>;

export const receiptMatchExplanation = (
	receipt: MatchInput,
): ReceiptMatchExplanation => {
	const account = receipt.accountReference.trim();
	const accountText =
		account === "" ? "An empty account number" : `Account number ${account}`;
	switch (receipt.match) {
		case "matched":
			return {
				headline:
					receipt.invoiceNumber !== null && receipt.invoiceNumber === account
						? `${accountText} equals invoice number ${receipt.invoiceNumber}.`
						: receipt.invoiceNumber !== null
							? `Applied to invoice ${receipt.invoiceNumber}.`
							: "Applied to an invoice.",
				tried: null,
			};
		case "credited":
			return {
				headline: `No invoice was applied. The amount was credited to ${receipt.customerName ?? "the customer"}'s balance.`,
				tried: null,
			};
		case "claimed":
			return {
				headline:
					"A payment intent claimed this receipt: the customer paid through Paybill instead of answering the prompt.",
				tried: null,
			};
		case "unverified":
			return {
				headline:
					"Safaricom has not confirmed this payment yet, so Senly has not matched it.",
				tried: null,
			};
		case "unmatched":
			return receipt.matchReason === "invoice_not_applied"
				? {
						headline: `${accountText} equals an invoice number, but the payment was not applied to that invoice.`,
						tried: "Compared the account number with invoice numbers.",
					}
				: {
						headline: `${accountText} equals no invoice number.`,
						tried: "Compared the account number with invoice numbers.",
					};
	}
};

export const DARAJA_RECEIPT_FIELDS = {
	receiptNumber: "TransID",
	accountReference: "BillRefNumber",
	paybill: "BusinessShortCode",
	providerTime: "TransTime",
	balanceAfter: "OrgAccountBalance",
	externalReference: "ThirdPartyTransID",
	receiverReference: "InvoiceNumber",
	amount: "TransAmount",
	phone: "MSISDN",
	name: "FirstName, MiddleName, LastName",
} as const;

export const withDarajaField = (
	label: string,
	field: keyof typeof DARAJA_RECEIPT_FIELDS,
): string => `${label} (${DARAJA_RECEIPT_FIELDS[field]})`;
