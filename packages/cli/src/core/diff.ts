import { palette } from "./color";

const CONTEXT = 3;
// Above this many cells the LCS table costs more than a preview is worth; show a full replace instead.
const MAX_CELLS = 4_000_000;

type Op = { kind: " " | "+" | "-"; line: string };

const toLines = (text: string): string[] => {
	if (text === "") return [];
	const lines = text.split("\n");
	if (lines.at(-1) === "") lines.pop();
	return lines;
};

const diffLines = (a: string[], b: string[]): Op[] => {
	if (a.length * b.length > MAX_CELLS) {
		return [
			...a.map((line): Op => ({ kind: "-", line })),
			...b.map((line): Op => ({ kind: "+", line })),
		];
	}
	const width = b.length + 1;
	const lcs = new Uint32Array((a.length + 1) * width);
	for (let i = a.length - 1; i >= 0; i--) {
		for (let j = b.length - 1; j >= 0; j--) {
			lcs[i * width + j] =
				a[i] === b[j]
					? (lcs[(i + 1) * width + j + 1] ?? 0) + 1
					: Math.max(
							lcs[(i + 1) * width + j] ?? 0,
							lcs[i * width + j + 1] ?? 0,
						);
		}
	}
	const ops: Op[] = [];
	let i = 0;
	let j = 0;
	for (;;) {
		const left = a[i];
		const right = b[j];
		if (left === undefined && right === undefined) break;
		if (left !== undefined && left === right) {
			ops.push({ kind: " ", line: left });
			i++;
			j++;
		} else if (
			left !== undefined &&
			(right === undefined ||
				(lcs[(i + 1) * width + j] ?? 0) >= (lcs[i * width + j + 1] ?? 0))
		) {
			ops.push({ kind: "-", line: left });
			i++;
		} else if (right !== undefined) {
			ops.push({ kind: "+", line: right });
			j++;
		}
	}
	return ops;
};

/** Renders a preview of writing `after` over `before` (null when the file doesn't exist yet). */
export const renderFileDiff = (
	before: string | null,
	after: string,
	path: string,
	opts: { color?: boolean } = {},
): string => {
	const c = palette(opts.color ?? false);
	if (before === after) return `${c.bold(path)} ${c.dim("(no changes)")}`;
	if (before === null) {
		const added = toLines(after).map((line) => c.green(`+ ${line}`));
		return [`${c.bold(path)} ${c.dim("(new file)")}`, ...added].join("\n");
	}

	const ops = diffLines(toLines(before), toLines(after));
	const keep = ops.map(() => false);
	ops.forEach((op, index) => {
		if (op.kind === " ") return;
		const from = Math.max(0, index - CONTEXT);
		const to = Math.min(ops.length - 1, index + CONTEXT);
		for (let k = from; k <= to; k++) keep[k] = true;
	});

	const out = [c.bold(path)];
	let elided = false;
	ops.forEach((op, index) => {
		if (!keep[index]) {
			elided = true;
			return;
		}
		if (elided && out.length > 1) out.push(c.dim("  ⋮"));
		elided = false;
		const text = `${op.kind} ${op.line}`;
		out.push(
			op.kind === "+" ? c.green(text) : op.kind === "-" ? c.red(text) : text,
		);
	});
	return out.join("\n");
};
