export const receiptHintKey = (hint: string | null): string | null => {
	const trimmed = hint?.trim().toLowerCase() ?? "";
	if (trimmed === "") return null;
	const colonIdx = trimmed.indexOf(":");
	return colonIdx > 0 ? trimmed.slice(0, colonIdx).trim() : trimmed;
};
