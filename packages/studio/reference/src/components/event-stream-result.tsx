import {
	DefaultResultDisplay,
	type ResultDisplayProps,
} from "fumadocs-openapi/playground/client";
import { buttonVariants } from "fumadocs-ui/components/ui/button";
import { CircleCheck, CircleX, SignpostIcon } from "lucide-react";
import { useSyncExternalStore } from "react";

import {
	type EventStreamFeed,
	type EventStreamFrame,
	type EventStreamSnapshot,
	eventStreamFeedFor,
	MAX_RETAINED_FRAMES,
} from "../lib/event-stream.ts";
import { InlineHighlight, ResponseBodyLanguage } from "./code-block.tsx";

const isJsonMediaType = (headers: Headers): boolean => {
	const mediaType = (headers.get("Content-Type") ?? "")
		.split(";", 1)[0]
		.trim()
		.toLowerCase();
	return mediaType === "application/json" || mediaType.endsWith("+json");
};

/** Fumadocs' result panel, except event-stream responses, which render live instead of after the body ends. */
export const PlaygroundResult = (props: ResultDisplayProps) => {
	if (props.data.type !== "response") {
		return <DefaultResultDisplay {...props} />;
	}
	const feed = eventStreamFeedFor(props.data.headers);
	if (feed === undefined) {
		return (
			<ResponseBodyLanguage
				value={isJsonMediaType(props.data.headers) ? "json" : undefined}
			>
				<DefaultResultDisplay {...props} />
			</ResponseBodyLanguage>
		);
	}
	return (
		<EventStreamResult
			feed={feed}
			status={props.data.status}
			url={props.data.url}
			onClose={props.reset}
		/>
	);
};

const STATE_LABEL: Record<EventStreamSnapshot["status"], string> = {
	streaming: "Receiving events",
	stopped: "Stopped",
	ended: "Closed by the server",
	failed: "Stream failed",
};

const summary = (snapshot: EventStreamSnapshot): string => {
	const count =
		snapshot.received === 1
			? "1 event"
			: `${snapshot.received.toLocaleString()} events`;
	switch (snapshot.status) {
		case "streaming":
			return snapshot.received === 0
				? "Connected. Waiting for the first event…"
				: `${count} received, newest first.`;
		case "stopped":
			return `Stopped after ${count}, newest first.`;
		case "ended":
			return `The server closed the stream after ${count}.`;
		case "failed":
			return `The stream failed after ${count}: ${snapshot.error ?? "unknown error"}`;
	}
};

const EventStreamResult = (props: {
	feed: EventStreamFeed;
	status: number;
	url: string;
	onClose: () => void;
}) => {
	const snapshot = useSyncExternalStore(
		props.feed.subscribe,
		props.feed.getSnapshot,
	);
	const frames = [...snapshot.frames].reverse();
	const firstIndex = snapshot.received - 1;

	return (
		<div className="mt-2 flex flex-col gap-3 border-y bg-fd-secondary px-3 py-2 text-fd-secondary-foreground">
			<div className="flex flex-wrap items-center gap-1.5">
				{/* The same status icon Fumadocs' own result panel leads with. */}
				{snapshot.status === "failed" ? (
					<CircleX
						aria-hidden="true"
						className="size-4 shrink-0 text-red-500"
					/>
				) : (
					<CircleCheck
						aria-hidden="true"
						className="size-4 shrink-0 text-green-500"
					/>
				)}
				<p className="me-auto text-sm font-medium text-nowrap">
					<span className="tabular-nums">{props.status}</span>{" "}
					{STATE_LABEL[snapshot.status]}
				</p>
				{snapshot.status === "streaming" && (
					<button
						type="button"
						className={buttonVariants({ size: "sm", variant: "outline" })}
						onClick={props.feed.stop}
					>
						Stop stream
					</button>
				)}
				<button
					type="button"
					className={buttonVariants({ size: "sm", variant: "outline" })}
					onClick={props.onClose}
				>
					Close
				</button>
			</div>
			{props.url !== "" && (
				<p
					className="flex items-start gap-2 font-mono text-xs break-all text-fd-muted-foreground"
					translate="no"
				>
					<SignpostIcon aria-hidden="true" className="size-4 shrink-0" />
					{props.url}
				</p>
			)}
			<p
				role="status"
				className="text-xs text-pretty text-fd-muted-foreground tabular-nums"
			>
				{summary(snapshot)}
				{snapshot.received > MAX_RETAINED_FRAMES &&
					` Only the latest ${MAX_RETAINED_FRAMES} are kept.`}
			</p>
			{frames.length > 0 && (
				<ol className="max-h-96 divide-y divide-fd-border overflow-auto rounded-lg border bg-fd-card text-fd-card-foreground">
					{frames.map((frame, index) => (
						<FrameRow key={firstIndex - index} frame={frame} />
					))}
				</ol>
			)}
		</div>
	);
};

const frameData = (data: string) => {
	try {
		return { lang: "json", code: JSON.stringify(JSON.parse(data), null, 2) };
	} catch {
		return { lang: "text", code: data };
	}
};

const FrameRow = (props: { frame: EventStreamFrame }) => (
	<li className="flex flex-col gap-1 px-3 py-2">
		<p className="flex min-w-0 items-baseline gap-2 text-xs">
			<span className="font-medium whitespace-nowrap" translate="no">
				{props.frame.event}
			</span>
			{props.frame.id !== null && (
				<span
					className="truncate font-mono text-fd-muted-foreground"
					title={props.frame.id}
					translate="no"
				>
					{props.frame.id}
				</span>
			)}
		</p>
		<InlineHighlight {...frameData(props.frame.data)} />
	</li>
);
