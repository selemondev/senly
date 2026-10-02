/** SSE frame builders for the system lane; a `: …` comment frame is a keepalive clients ignore. */
import type { StreamFrameEvent } from "./contract";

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
