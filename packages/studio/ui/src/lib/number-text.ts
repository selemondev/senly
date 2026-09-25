/**
 * What a number box keeps of what was typed or pasted: ASCII digits and the
 * first `.`. Whole-number boxes keep the dot too, so `1.5` reaches validation
 * and gets a message instead of quietly becoming `15`.
 */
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

/**
 * Filters a number box in place and returns what it kept. Writing the DOM
 * value here, with the caret moved back over what was dropped, stops React
 * from restoring the old value itself, which would throw the caret to the end.
 * A second dot typed into `12.3` is the one dropped, so the value never
 * quietly becomes `1.23`.
 */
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
