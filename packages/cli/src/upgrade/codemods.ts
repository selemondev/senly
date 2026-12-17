import {
	findCreateSenlyCalls,
	lineNumberAt,
	type ObjectPropertySpan,
} from "./create-senly-options";
import type { Codemod, CodemodNotice } from "./releases";

interface Edit {
	start: number;
	end: number;
	replacement: string;
}

const applyEdits = (source: string, edits: readonly Edit[]): string => {
	if (edits.length === 0) return source;
	const sorted = edits.toSorted((a, b) => b.start - a.start);
	let result = source;
	for (const edit of sorted) {
		result =
			result.slice(0, edit.start) + edit.replacement + result.slice(edit.end);
	}
	return result;
};

const lineStartOf = (source: string, index: number): number => {
	const newline = source.lastIndexOf("\n", index - 1);
	return newline === -1 ? 0 : newline + 1;
};

const lineEndOf = (source: string, index: number): number => {
	const newline = source.indexOf("\n", index);
	return newline === -1 ? source.length : newline + 1;
};

const isHorizontalWhitespace = (text: string): boolean => /^[ \t]*$/.test(text);

const removalEditForProperty = (
	source: string,
	prop: ObjectPropertySpan,
): Edit => {
	const startLine = lineStartOf(source, prop.propStart);
	const beforeOnLine = source.slice(startLine, prop.propStart);
	const afterEnd = prop.hasTrailingComma ? prop.commaEnd : prop.propEnd;
	const endLine = lineEndOf(source, afterEnd);
	const afterOnLine = source.slice(afterEnd, endLine).replace(/\r?\n$/, "");

	if (isHorizontalWhitespace(beforeOnLine) && afterOnLine.trim() === "") {
		return { start: startLine, end: endLine, replacement: "" };
	}

	if (prop.hasTrailingComma) {
		let end = prop.commaEnd;
		while (end < source.length && (source[end] === " " || source[end] === "\t"))
			end += 1;
		return { start: prop.propStart, end, replacement: "" };
	}

	if (prop.prevCommaPos !== null) {
		return {
			start: prop.prevCommaPos,
			end: prop.propEnd,
			replacement: "",
		};
	}

	return { start: prop.propStart, end: prop.propEnd, replacement: "" };
};

const IDENTIFIER_PATTERN = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

const redactBindingLiterals = (
	source: string,
	identifiers: ReadonlySet<string>,
): string => {
	let redacted = source;
	for (const name of identifiers) {
		const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
		const pattern = new RegExp(
			`(\\b(?:const|let|var)\\s+${escaped}(?:\\s*:\\s*[^=]+)?\\s*=\\s*)(?:"(?:\\\\.|[^"\\\\])*"|'(?:\\\\.|[^'\\\\])*'|\`(?:\\\\.|[^\`\\\\])*\`)`,
			"g",
		);
		redacted = redacted.replace(pattern, '$1"[redacted]"');
	}
	return redacted;
};

const redactSecretSource = (source: string) => {
	const edits: Edit[] = [];
	const identifiers = new Set<string>();
	for (const call of findCreateSenlyCalls(source)) {
		for (const prop of call.properties) {
			if (prop.key !== "secret") continue;
			if (prop.shorthand) {
				identifiers.add(prop.key);
				continue;
			}
			const valueText = source.slice(prop.valueStart, prop.valueEnd).trim();
			if (IDENTIFIER_PATTERN.test(valueText)) {
				identifiers.add(valueText);
			}
			edits.push({
				start: prop.valueStart,
				end: prop.valueEnd,
				replacement: '"[redacted]"',
			});
		}
	}
	const withPropertyRedacted = applyEdits(source, edits);
	return {
		before:
			identifiers.size === 0
				? withPropertyRedacted
				: redactBindingLiterals(withPropertyRedacted, identifiers),
		identifiers,
	};
};

export const REMOVE_OPTIONS_SECRET: Codemod = {
	id: "remove-options-secret",
	summary: "Remove the removed secret option from createSenly calls",
	transform(source) {
		const edits: Edit[] = [];
		for (const call of findCreateSenlyCalls(source)) {
			for (const prop of call.properties) {
				if (prop.key !== "secret") continue;
				edits.push(removalEditForProperty(source, prop));
			}
		}
		return applyEdits(source, edits);
	},
	redactBefore(source) {
		return redactSecretSource(source).before;
	},
	redactDiff(before, after) {
		const { before: redactedBefore, identifiers } = redactSecretSource(before);
		const redactedAfter =
			identifiers.size === 0
				? after
				: redactBindingLiterals(after, identifiers);
		return { before: redactedBefore, after: redactedAfter };
	},
	notices(before, after, file): CodemodNotice[] {
		if (before === after) return [];
		return [
			{
				codemod: "remove-options-secret",
				level: "warn",
				file,
				message:
					"Removed secret from createSenly(...). Set the same value as SENLY_SECRET in the environment before deploying so existing sealed secrets, tokens, and payer hashes stay readable.",
			},
		];
	},
};

const CREATE_SENLY_IMPORT =
	/\b(?:import|const|let|var)\s*\{[^}]*\bcreateSenly\s*(?=[,}])[^}]*\}\s*(?:from\s*|=\s*require\s*\(\s*)["']@senlys?\/core["']/;

const unversionedCalls = (source: string) => {
	if (!CREATE_SENLY_IMPORT.test(source)) return [];
	return findCreateSenlyCalls(source).filter(
		(call) => !call.properties.some((property) => property.key === "version"),
	);
};

export const PIN_API_VERSION: Codemod = {
	id: "pin-api-version",
	summary: 'Set version to "2026-11-26" on unversioned createSenly calls',
	transform(source) {
		const edits: Edit[] = [];
		for (const call of unversionedCalls(source)) {
			if (call.hasUnknownKeys) continue;
			const start = call.openBrace + 1;
			const spacing = /^\s*/.exec(source.slice(start, call.closeBrace))?.[0];
			edits.push({
				start,
				end: start,
				replacement: `${spacing ?? ""}version: "2026-11-26"${call.properties.length ? "," : ""}`,
			});
		}
		return applyEdits(source, edits);
	},
	notices(_before, after, file): CodemodNotice[] {
		return unversionedCalls(after)
			.filter((call) => call.hasUnknownKeys)
			.map((call) => ({
				codemod: "pin-api-version",
				level: "warn",
				file,
				line: lineNumberAt(after, call.openBrace),
				message:
					'Check the createSenly options for a version. If missing, add version: "2026-11-26".',
			}));
	},
};

const PINNED_VERSION_MARKER = "TODO(senly 2.0.0):";
const PINNED_VERSION_COMMENT =
	'// TODO(senly 2.0.0): API version "2026-08-27" was removed. Update to "2026-11-26".';

const findPinnedLegacyVersions = (
	source: string,
): { prop: ObjectPropertySpan; lineStart: number; indent: string }[] => {
	const found: {
		prop: ObjectPropertySpan;
		lineStart: number;
		indent: string;
	}[] = [];
	for (const call of findCreateSenlyCalls(source)) {
		for (const prop of call.properties) {
			if (prop.key !== "version" || prop.stringLiteralValue !== "2026-08-27") {
				continue;
			}
			const lineStart = lineStartOf(source, prop.propStart);
			const prefix = source.slice(lineStart, prop.propStart);
			const indent = /^([ \t]*)/.exec(prefix)?.[1] ?? "";
			found.push({ prop, lineStart, indent });
		}
	}
	return found;
};

const hasPrecedingMarker = (source: string, lineStart: number): boolean => {
	if (lineStart === 0) return false;
	const prevEnd = lineStart - 1;
	const prevStart = lineStartOf(source, prevEnd);
	return source.slice(prevStart, prevEnd).includes(PINNED_VERSION_MARKER);
};

export const FLAG_PINNED_API_VERSION: Codemod = {
	id: "flag-pinned-api-version",
	summary: 'Flag createSenly calls pinned to removed API version "2026-08-27"',
	transform(source) {
		const eol = source.includes("\r\n") ? "\r\n" : "\n";
		const edits: Edit[] = [];
		for (const match of findPinnedLegacyVersions(source)) {
			if (hasPrecedingMarker(source, match.lineStart)) continue;
			edits.push({
				start: match.lineStart,
				end: match.lineStart,
				replacement: `${match.indent}${PINNED_VERSION_COMMENT}${eol}`,
			});
		}
		return applyEdits(source, edits);
	},
	notices(_before, after, file): CodemodNotice[] {
		return findPinnedLegacyVersions(after).map((match) => ({
			codemod: "flag-pinned-api-version",
			level: "warn",
			file,
			line: lineNumberAt(after, match.prop.propStart),
			message:
				'Pinned API version "2026-08-27" was removed in 2.0.0. Update to version: "2026-11-26".',
		}));
	},
};
