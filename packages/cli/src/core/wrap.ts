import { stripVTControlCharacters } from "node:util";

export const visibleLength = (text: string): number =>
	stripVTControlCharacters(text).length;

const COMMAND = /^\s*(?:npx|pnpm|yarn|bunx|https?:\/\/)/;

export const isUnbreakable = (line: string): boolean => COMMAND.test(line);

export const wrapLine = (line: string, width: number, hang = 0): string[] => {
	if (!Number.isFinite(width) || visibleLength(line) <= width) return [line];
	if (isUnbreakable(line)) return [line];
	const lead = /^ */.exec(line)?.[0] ?? "";
	const words = line.slice(lead.length).split(" ");
	const lines: string[] = [];
	let current = lead;
	let empty = true;
	const indent = " ".repeat(lead.length + hang);
	for (const word of words) {
		if (empty) {
			current += word;
			empty = false;
		} else if (visibleLength(current) + 1 + visibleLength(word) <= width) {
			current += ` ${word}`;
		} else {
			lines.push(current);
			current = `${indent}${word}`;
		}
	}
	lines.push(current);
	return lines;
};

export const wrapText = (text: string, width: number, hang = 0): string[] =>
	text.split("\n").flatMap((line) => wrapLine(line, width, hang));
