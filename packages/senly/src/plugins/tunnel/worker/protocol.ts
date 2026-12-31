import { Buffer } from "node:buffer";
import { createHmac, timingSafeEqual } from "node:crypto";

import type { CallbackRelayPolicy, CallbackRoute } from "@senly/provider";

export const RELAY_PATH = "/__senly/relay";
export const CONNECT_HEADER = "x-senly-relay-auth";
export const CONNECT_SKEW_MS = 30_000;
export const ALARM_FLOOR_MS = 250;
export const MAX_QUEUED_CALLBACKS = 10_000;
export const NOTICE_LIMIT = 200;
export const NOTICE_BATCH = 20;
export const RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
export const VALIDATION_TIMEOUT_MS = 5_000;
export const WEBSOCKET_OPEN_TIMEOUT_MS = 10_000;

export const BODY_CHUNK_BYTES = 64 * 1024;

export type HeaderPairs = [string, string][];

export type RelayCallback = {
	readonly path: string;
	readonly kind: CallbackRoute["type"];
	readonly relay: CallbackRelayPolicy;
};

export type CallbackKind = string;

export function callbackKey({ kind, path }: RelayCallback) {
	return (kind === "return" ? "GET " : "POST ") + path;
}

const studioMethods = new Set([
	"GET",
	"HEAD",
	"POST",
	"PUT",
	"PATCH",
	"DELETE",
]);
const studioHeaders = new Set([
	"content-type",
	"accept",
	"idempotency-key",
	"last-event-id",
	"senly-version",
]);

export function isStudioRequest(method: string, target: string) {
	if (!studioMethods.has(method) || !target.startsWith("/api/studio/"))
		return false;
	const path = target.split("?")[0];
	if (!path || path.includes("\\") || /%2f|%5c/i.test(path)) return false;
	const parsed = new URL(target, "http://127.0.0.1");
	return parsed.pathname + parsed.search === target;
}

export function studioRequestHeaders(
	target: string,
	headers: HeaderPairs,
): HeaderPairs {
	const reference = target.split("?")[0] === "/api/studio/reference/proxy";
	return headers.filter(([key]) => {
		const name = key.toLowerCase();
		return (
			studioHeaders.has(name) ||
			(reference &&
				name !== CONNECT_HEADER &&
				(name === "authorization" || name.startsWith("x-senly-")))
		);
	});
}

export type NoticeEvent =
	| "callback.queued"
	| "callback.refused"
	| "callback.expired"
	| "callback.dropped"
	| "page.while_down";

export type NoticeDetails = {
	path: string;
	method?: string;
	ip?: string | null;
	kind?: CallbackKind;
};

type ReplayPage = { t: "next"; after: number; through: number };

export type RelayToApp =
	| ReplayPage
	| {
			t: "req";
			id: string;
			m: string;
			u: string;
			h: HeaderPairs;
			ip: string | null;
			end: boolean;
	  }
	| { t: "rqb"; id: string; d: string }
	| { t: "rqe"; id: string }
	| { t: "abort"; id: string }
	| {
			t: "wso";
			id: string;
			u: string;
			h: HeaderPairs;
			protocols: string[];
			ip: string | null;
	  }
	| { t: "wsm"; id: string; d: string; bin: boolean }
	| { t: "wsc"; id: string; code: number; reason: string }
	| {
			t: "cb";
			id: string;
			at: number;
			replay: boolean;
			kind: CallbackKind;
			m: string;
			u: string;
			h: HeaderPairs;
			d: string;
			ip: string | null;
	  }
	| ({
			t: "nt";
			id: string;
			at: number;
			replay: boolean;
			event: NoticeEvent;
	  } & NoticeDetails);

export type RelayToRelay =
	| ReplayPage
	| { t: "ready" }
	| {
			t: "res";
			id: string;
			s: number;
			st: string;
			h: HeaderPairs;
	  }
	| { t: "rsb"; id: string; d: string }
	| { t: "rse"; id: string }
	| { t: "rerr"; id: string; message: string }
	| { t: "ack"; id: string }
	| { t: "wso-ok"; id: string; protocol: string }
	| { t: "wso-err"; id: string; message: string }
	| { t: "wsm"; id: string; d: string; bin: boolean }
	| { t: "wsc"; id: string; code: number; reason: string };

export const keyBytes = (key: string): Uint8Array =>
	Buffer.from(key, "base64url");

// oxlint-disable-next-line senly/no-direct-time-read -- the Worker runs on Cloudflare and cannot import the app clock.
export const nowMs = (): number => Date.now();

const sign = (key: string, text: string): string =>
	createHmac("sha256", keyBytes(key)).update(text).digest("base64url");

const matches = (expected: string, actual: string): boolean => {
	const left = Buffer.from(expected);
	const right = Buffer.from(actual);
	return left.length === right.length && timingSafeEqual(left, right);
};

export const signFrame = (key: string, frame: RelayToApp): string => {
	const payload = JSON.stringify(frame);
	return `${sign(key, payload)}.${payload}`;
};

export const openFrame = (key: string, text: string): RelayToApp | null => {
	const split = text.indexOf(".");
	if (split < 1) return null;
	const payload = text.slice(split + 1);
	if (!matches(sign(key, payload), text.slice(0, split))) return null;
	try {
		// SAFETY: `payload` passed HMAC verification against `key`, so it was serialized by `signFrame` from a `RelayToApp` frame.
		return JSON.parse(payload) as RelayToApp;
	} catch {
		return null;
	}
};

export const connectHeaderValue = (key: string, issuedAt: number): string =>
	`${issuedAt}.${sign(key, `connect.${issuedAt}`)}`;

export const readConnect = (
	key: string,
	header: string | null,
	now: number,
): number | null => {
	const split = header?.indexOf(".") ?? -1;
	if (!header || split < 1) return null;
	const issuedAt = header.slice(0, split);
	if (!/^\d{1,15}$/.test(issuedAt)) return null;
	if (Math.abs(now - Number(issuedAt)) > CONNECT_SKEW_MS) return null;
	const expected = sign(key, `connect.${issuedAt}`);
	return matches(expected, header.slice(split + 1)) ? Number(issuedAt) : null;
};

export const toBase64 = (bytes: Uint8Array): string =>
	Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString(
		"base64",
	);

export const fromBase64 = (text: string): Uint8Array<ArrayBuffer> => {
	const bytes = Buffer.from(text, "base64");
	const copy = new Uint8Array(bytes.byteLength);
	copy.set(bytes);
	return copy;
};
