/**
 * The system lane's SSE byte format. Pure string builders, so the frame shape
 * is a fact the tests pin without a socket: an `id:` line only when the frame
 * has one, the `event:` line, a single `data:` line of json, and the blank
 * line that terminates the frame. A comment (`: …`) is a keepalive a client
 * must ignore.
 */
import type { StreamFrameEvent } from "./contract";

/** One frame as the route serializes it onto the wire. */
export type StreamFrame = {
	id: string | null;
	event: StreamFrameEvent;
	data: unknown;
};

export const serializeFrame = (frame: StreamFrame): string =>
	(frame.id === null ? "" : `id: ${frame.id}\n`) +
	`event: ${frame.event}\n` +
	`data: ${JSON.stringify(frame.data)}\n\n`;

export const serializeComment = (text: string): string => `: ${text}\n\n`;
