/**
 * STK ResultCodes that end a transaction without moving money. Any other non-zero code, such as
 * 4999 "still under processing", is not final.
 * Sources: Safaricom Daraja docs (M-Pesa Express Query and B2C result codes), the SasaPay M-Pesa
 * result code reference, the Vukisha Daraja error reference, and live sandbox answers.
 */
export const DARAJA_STK_FINAL_FAILURE_CODES: ReadonlySet<string> = new Set([
	"1", // Insufficient balance (Daraja B2C docs; SasaPay C2B codes)
	"2", // Declined: below the minimum transaction amount (Daraja B2C docs)
	"3", // Declined: above the maximum transaction amount (Daraja B2C docs)
	"4", // Declined: would exceed the daily transfer limit (Daraja B2C docs)
	"8", // Declined: would exceed the maximum account balance (Daraja B2C docs)
	"17", // System internal error / rule limited (SasaPay; Vukisha)
	"1019", // Transaction expired (Vukisha)
	"1025", // Error sending the push request (Vukisha)
	"1032", // Request cancelled by user (Daraja M-Pesa Express Query docs)
	"1037", // DS timeout, user cannot be reached (SasaPay; Vukisha; seen in sandbox)
	"2001", // Wrong PIN / initiator information invalid (Daraja B2C docs)
	"2028", // Not permitted by product assignment (Daraja B2C docs)
	"8006", // Security credential locked (Daraja B2C docs)
	"SFC_IC0003", // Operator does not exist (Daraja B2C docs)
]);
