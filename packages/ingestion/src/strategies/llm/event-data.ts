export function eventData(read: (data: string) => void) {
	const decoder = new TextDecoder();
	const fragments: string[] = [];
	const data: string[] = [];
	let afterCR = false;

	const acceptLine = (line: string) => {
		if (line === "") {
			if (data.length) read(data.join("\n"));
			data.length = 0;
		} else if (line === "data") {
			data.push("");
		} else if (line.startsWith("data:")) {
			data.push(line.slice(line[5] === " " ? 6 : 5));
		}
	};

	const consume = (text: string) => {
		if (!text) return;
		let start = afterCR && text[0] === "\n" ? 1 : 0;
		afterCR = text.endsWith("\r");
		for (let i = start; i < text.length; i++) {
			if (text[i] !== "\n" && text[i] !== "\r") continue;
			fragments.push(text.slice(start, i));
			acceptLine(fragments.join(""));
			fragments.length = 0;
			if (text[i] === "\r" && text[i + 1] === "\n") i++;
			start = i + 1;
		}
		if (start < text.length) fragments.push(text.slice(start));
	};

	return {
		push(chunk: Uint8Array) {
			consume(decoder.decode(chunk, { stream: true }));
		},
		finish() {
			consume(decoder.decode() + "\n\n");
		},
	};
}
