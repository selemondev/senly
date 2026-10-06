export type Paint = (text: string) => string;

export interface Palette {
	bold: Paint;
	dim: Paint;
	red: Paint;
	green: Paint;
	yellow: Paint;
	cyan: Paint;
}

const style =
	(open: number, close: number): Paint =>
	(text) =>
		`\u001b[${open}m${text}\u001b[${close}m`;

const plain: Paint = (text) => text;

const colored: Palette = {
	bold: style(1, 22),
	dim: style(2, 22),
	red: style(31, 39),
	green: style(32, 39),
	yellow: style(33, 39),
	cyan: style(36, 39),
};

const uncolored: Palette = {
	bold: plain,
	dim: plain,
	red: plain,
	green: plain,
	yellow: plain,
	cyan: plain,
};

export const palette = (enabled: boolean): Palette =>
	enabled ? colored : uncolored;

/** Follows the NO_COLOR and FORCE_COLOR conventions, otherwise colours only a TTY. */
export const supportsColor = (stream: { isTTY?: boolean }): boolean => {
	if (process.env.NO_COLOR) return false;
	const force = process.env.FORCE_COLOR;
	if (force !== undefined) return force !== "0" && force !== "false";
	return stream.isTTY === true && process.env.TERM !== "dumb";
};
