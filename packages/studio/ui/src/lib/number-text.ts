export const numberText = (typed: string): string => {
	let kept = "";
	let dotted = false;
	for (const character of typed) {
		if (character >= "0" && character <= "9") {
			kept += character;
		} else if (character === "." && !dotted) {
			kept += character;
			dotted = true;
		}
	}
	return kept;
};

export const keepNumberText = (input: HTMLInputElement): string => {
	const typed = input.value;
	const kept = numberText(typed);
	if (kept === typed) return kept;
	let source = typed;
	let caret = input.selectionStart;
	if (
		caret !== null &&
		caret > 0 &&
		typed[caret - 1] === "." &&
		typed.indexOf(".") !== typed.lastIndexOf(".")
	) {
		source = typed.slice(0, caret - 1) + typed.slice(caret);
		caret -= 1;
	}
	const result = numberText(source);
	const at =
		caret === null ? result.length : numberText(source.slice(0, caret)).length;
	input.value = result;
	input.setSelectionRange(at, at);
	return result;
};
