import { styleText } from "node:util";

export type Paint = (text: string) => string;

export interface Palette {
	bold: Paint;
	dim: Paint;
	gray: Paint;
	red: Paint;
	green: Paint;
	yellow: Paint;
	blue: Paint;
	cyan: Paint;
}

type Format = Parameters<typeof styleText>[0];

// The caller decides whether to colour, so styleText must not second-guess it against process.stdout.
const style =
	(format: Format): Paint =>
	(text) =>
		styleText(format, text, { validateStream: false });

const plain: Paint = (text) => text;

const colored: Palette = {
	bold: style("bold"),
	dim: style("dim"),
	gray: style("gray"),
	red: style("red"),
	green: style("green"),
	yellow: style("yellow"),
	blue: style("blue"),
	cyan: style("cyan"),
};

const uncolored: Palette = {
	bold: plain,
	dim: plain,
	gray: plain,
	red: plain,
	green: plain,
	yellow: plain,
	blue: plain,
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
