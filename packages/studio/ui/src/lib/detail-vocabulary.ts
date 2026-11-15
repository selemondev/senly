export const DETAIL_LABELS = {
	rawData: "Raw data",
	payload: "Payload",
	metadata: "Metadata",
	activity: "Activity",
	error: "Error",
	completed: "Completed",
	created: "Created",
	updated: "Updated",
	mpesaResult: "M-PESA result",
	handling: "Handling",
	mpesaReceipt: "M-PESA receipt",
	phone: "Phone",
	openInDatabase: "Open in database",
} as const;

export const MPESA = "M-PESA";

export const RELATED_ROWS = 5;

export const viewAllLabel = (count: number): string =>
	`View all (${new Intl.NumberFormat("en-US").format(count)})`;

export const relatedEmptyText = (
	plural: string,
	record: string,
	fills = "",
): string =>
	`No ${plural} for this ${record} yet.${fills === "" ? "" : ` ${fills}`}`;
