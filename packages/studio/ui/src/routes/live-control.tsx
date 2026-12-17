import { Button } from "@senly/ui/react/button";
import { Pause, Play } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import type { ReactElement } from "react";

import { StatusBadge } from "../components/status-badge";
import type { StatusTone } from "../lib/domain-format";
import type { StreamState } from "../lib/queries";

import "./domain.css";

const STREAM_STATUS = {
	connecting: { label: "Connecting…", tone: "info" },
	open: { label: "Live", tone: "positive" },
	reconnecting: { label: "Reconnecting…", tone: "warning" },
	paused: { label: "Paused", tone: "neutral" },
} as const satisfies Record<
	StreamState | "paused",
	{ label: string; tone: StatusTone }
>;

export const LiveControl = ({
	live,
	compact = false,
	variant = "outline",
	state,
	subject,
	onToggle,
}: {
	live: boolean;
	compact?: boolean;
	variant?: "default" | "outline";
	state: StreamState;
	subject: string;
	onToggle: () => void;
}): ReactElement => {
	const status = STREAM_STATUS[live ? state : "paused"];
	const action = live ? "Pause" : "Watch";
	return (
		<span className="domain-live-control">
			<Button
				variant={variant}
				data-action-tone={live ? "pause" : "success"}
				onClick={onToggle}
				aria-label={`${action} live ${subject}`}
			>
				<AnimatePresence mode="popLayout" initial={false}>
					<motion.span
						key={live ? "pause" : "play"}
						className="domain-swap-icon"
						data-icon="inline-start"
						initial={{ opacity: 0, scale: 0.25, filter: "blur(4px)" }}
						animate={{ opacity: 1, scale: 1, filter: "blur(0px)" }}
						exit={{ opacity: 0, scale: 0.25, filter: "blur(4px)" }}
						transition={{ type: "spring", duration: 0.3, bounce: 0 }}
					>
						{live ? <Pause aria-hidden="true" /> : <Play aria-hidden="true" />}
					</motion.span>
				</AnimatePresence>
				<span>
					{action}
					{compact ? (
						" live"
					) : (
						<span className="domain-live-control__subject">
							{" "}
							live {subject}
						</span>
					)}
				</span>
			</Button>
			{!compact && (
				<StatusBadge tone={status.tone} role="status">
					{status.label}
				</StatusBadge>
			)}
		</span>
	);
};
