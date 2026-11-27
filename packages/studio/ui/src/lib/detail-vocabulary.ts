export const DETAIL_LABELS = {
	rawData: "Raw data",
	payload: "Payload",
	metadata: "Metadata",
	activity: "Activity",
	error: "Error",
	completed: "Completed",
	created: "Created",
	updated: "Updated",
	providerResult: "Provider result",
	handling: "Handling",
	providerReceipt: "Receipt",
	phone: "Phone",
	openInDatabase: "Open in database",
} as const;

export const RELATED_ROWS = 5;

export const viewAllLabel = (count: number): string =>
	`View all (${new Intl.NumberFormat("en-US").format(count)})`;

export const relatedEmptyText = (plural: string, record: string): string =>
	`No ${plural} for this ${record} yet.`;
