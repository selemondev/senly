import { type Readable, Transform } from "node:stream";

import type { IngestionStrategy, StrategyContext } from "../types";
import { sendSplit } from "./delta-time";

/** Counts the bytes read through a Node.js stream and sends `bytes` when it ends. Wraps one stream for one customer. */
export class StreamStrategy implements IngestionStrategy<Readable> {
	readonly name = "stream";
	readonly #source: Readable;
	#claimed = false;

	constructor(source: Readable) {
		this.#source = source;
	}

	client(context: StrategyContext): Readable {
		if (this.#claimed) {
			throw new Error(
				"A StreamStrategy wraps one stream for one customer; create a strategy per stream",
			);
		}
		this.#claimed = true;
		let bytes = 0;
		const counter = new Transform({
			transform(chunk: Uint8Array | string, _encoding, callback) {
				bytes += Buffer.byteLength(chunk);
				callback(null, chunk);
			},
			flush: (callback) => {
				sendSplit(context, this.name, "bytes", bytes);
				callback();
			},
		});
		this.#source.on("error", (error) => counter.destroy(error));
		return this.#source.pipe(counter);
	}
}
