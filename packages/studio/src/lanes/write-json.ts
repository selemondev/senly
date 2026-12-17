export const WRITE_BODY_LIMIT_BYTES = 64 * 1024;

export const fitsWriteBody = (text: string): boolean =>
	text.length <= WRITE_BODY_LIMIT_BYTES &&
	new TextEncoder().encode(text).byteLength <= WRITE_BODY_LIMIT_BYTES;

type ParsedWrite =
	| { ok: true; value: unknown }
	| { ok: false; reason: "syntax" | "value"; message: string };

export const parseWriteJson = (
	text: string,
	enclosingLevels = 0,
): ParsedWrite => {
	let root: unknown;
	try {
		root = JSON.parse(text);
	} catch {
		return {
			ok: false,
			reason: "syntax",
			message: "the request body is not valid json.",
		};
	}
	const stack = [{ value: root, depth: enclosingLevels }];
	while (stack.length) {
		const item = stack.pop();
		if (!item) break;
		const { value, depth } = item;
		if (value === Infinity || value === -Infinity) {
			return {
				ok: false,
				reason: "value",
				message: "Use finite numbers in JSON.",
			};
		}
		if (!(value instanceof Object)) continue;
		if (depth >= 64)
			return {
				ok: false,
				reason: "value",
				message: "Use at most 64 levels of nested JSON in the request.",
			};
		if (Object.hasOwn(value, "__proto__")) {
			return {
				ok: false,
				reason: "value",
				message: 'Rename the reserved JSON key "__proto__".',
			};
		}
		for (const child of Object.values(value)) {
			stack.push({ value: child, depth: depth + 1 });
		}
	}
	return { ok: true, value: root };
};
