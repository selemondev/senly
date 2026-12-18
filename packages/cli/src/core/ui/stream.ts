import { Writable } from "node:stream";

import type { Mode } from "../mode";

const DECODER = new TextDecoder();

class ClackStream extends Writable {
	columns: number;
	rows = process.stderr.rows;
	readonly #emit: (text: string) => void;

	constructor(emit: (text: string) => void, mode: Mode) {
		super();
		this.#emit = emit;
		this.columns = mode.stderr.columns;
		Object.defineProperty(this, "isTTY", {
			value: mode.stderr.tty,
			enumerable: true,
		});
	}

	override _write(
		chunk: string | Uint8Array,
		_encoding: BufferEncoding,
		callback: (error?: Error | null) => void,
	): void {
		this.#emit(chunk instanceof Uint8Array ? DECODER.decode(chunk) : chunk);
		callback();
	}
}

export const createClackStream = (
	emit: (text: string) => void,
	mode: Mode,
): Writable => new ClackStream(emit, mode);
