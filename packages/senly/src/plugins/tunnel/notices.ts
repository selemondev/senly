import type { RelayNotice, RelayNoticeEvent } from "./client";

export type RelayNoticeReport = {
	type: string;
	level: "info" | "warn";
	message: string;
	timestamp: number | undefined;
	data: {
		arrivedAt: string;
		path: string;
		method?: string;
		ip?: string | null;
		kind?: string;
	};
};

const TYPES: Record<RelayNoticeEvent, string> = {
	"callback.queued": "tunnel.callback_queued",
	"callback.replayed": "tunnel.callback_replayed",
	"callback.refused": "tunnel.callback_refused",
	"callback.expired": "tunnel.callback_expired",
	"callback.dropped": "tunnel.callback_dropped",
	"page.while_down": "tunnel.page_while_down",
};

const describe = (notice: RelayNotice, arrivedAt: string): string => {
	const { path } = notice;
	switch (notice.event) {
		case "callback.queued":
			return `Queued callback ${path} that arrived at ${arrivedAt} while the app was not running. It will replay when the app connects.`;
		case "callback.replayed":
			return `Replayed callback ${path} that first arrived at ${arrivedAt}.`;
		case "callback.refused":
			return `Refused callback ${path} from ${notice.ip ?? "an unknown IP"} at ${arrivedAt}. This callback does not allow that source IP.`;
		case "callback.expired":
			return `Dropped callback ${path} that arrived at ${arrivedAt}. It was older than 7 days.`;
		case "callback.dropped":
			return `Refused callback ${path} at ${arrivedAt} with HTTP 503. The queue was full.`;
		case "page.while_down":
			return `${notice.method ?? "GET"} ${path} arrived at ${arrivedAt} while the app was not running.`;
	}
};

export const reportRelayNotice = (notice: RelayNotice): RelayNoticeReport => {
	const arrivedAt = new Date(notice.arrivedAt).toISOString();
	return {
		type: TYPES[notice.event],
		level:
			notice.event === "callback.refused" ||
			notice.event === "callback.expired" ||
			notice.event === "callback.dropped"
				? "warn"
				: "info",
		message: describe(notice, arrivedAt),
		timestamp:
			notice.event === "callback.replayed" ? undefined : notice.arrivedAt,
		data: {
			arrivedAt,
			path: notice.path,
			method: notice.method,
			ip: notice.ip,
			kind: notice.kind,
		},
	};
};
