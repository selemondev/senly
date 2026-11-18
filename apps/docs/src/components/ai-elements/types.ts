export type ToolState =
	| "input-streaming"
	| "input-available"
	| "approval-requested"
	| "approval-responded"
	| "output-available"
	| "output-error"
	| "output-denied";

export type ToolApproval =
	| { id: string; approved?: boolean; reason?: string }
	| undefined;
