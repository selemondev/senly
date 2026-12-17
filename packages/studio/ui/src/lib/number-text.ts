const groupedNumber = /^\d{1,3}(?:,\d{3})+(?:\.\d+)?$/u;

export const numberText = (typed: string): string =>
	groupedNumber.test(typed) ? typed.replaceAll(",", "") : typed;

export const keepNumberText = (input: HTMLInputElement): string => {
	const typed = input.value;
	const normalized = numberText(typed);
	if (normalized === typed) return typed;
	const caret = input.selectionStart ?? typed.length;
	const position = typed.slice(0, caret).replaceAll(",", "").length;
	input.value = normalized;
	input.setSelectionRange(position, position);
	return normalized;
};
