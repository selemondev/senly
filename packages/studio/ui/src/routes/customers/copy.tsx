import { Button } from "@senly/ui/button";
import { Check, Copy } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { useEffect, useState } from "react";
import type { ReactElement } from "react";

const COPIED_MS = 1600;

/**
 * The async Clipboard API needs a secure context (Studio over the LAN is plain
 * http) and a permission the browser can refuse, so a refusal falls back to
 * the legacy selection-and-copy path.
 */
export const writeClipboard = async (value: string): Promise<boolean> => {
	try {
		await navigator.clipboard.writeText(value);
		return true;
	} catch {
		// Missing API, insecure origin or a denied permission: try the old way.
	}
	const holder = document.createElement("textarea");
	holder.value = value;
	holder.readOnly = true;
	holder.style.position = "fixed";
	holder.style.top = "0";
	holder.style.opacity = "0";
	document.body.append(holder);
	holder.select();
	let copied = false;
	try {
		copied = document.execCommand("copy");
	} catch {
		copied = false;
	}
	holder.remove();
	return copied;
};

/** `true` for one {@link COPIED_MS} window after `copy` succeeds. */
export const useCopy = (): [boolean, (value: string) => void] => {
	const [copied, setCopied] = useState(false);
	useEffect(() => {
		if (!copied) return;
		const timer = setTimeout(() => setCopied(false), COPIED_MS);
		return () => {
			clearTimeout(timer);
		};
	}, [copied]);
	return [
		copied,
		(value) => {
			void writeClipboard(value).then(setCopied);
		},
	];
};

/**
 * The copy → check swap. The outgoing icon pops out of layout while the
 * incoming one blurs and scales in, so the button never jumps and the change
 * reads as feedback rather than a flicker.
 */
export const CopyIcon = ({
	copied,
	placement,
}: {
	copied: boolean;
	/** Which edge of its button the icon sits on, for optical padding. */
	placement?: "inline-start" | "inline-end";
}): ReactElement => (
	<AnimatePresence mode="popLayout" initial={false}>
		<motion.span
			key={copied ? "copied" : "copy"}
			className="domain-copy-icon"
			data-icon={placement}
			initial={{ opacity: 0, scale: 0.25, filter: "blur(4px)" }}
			animate={{ opacity: 1, scale: 1, filter: "blur(0px)" }}
			exit={{ opacity: 0, scale: 0.25, filter: "blur(4px)" }}
			transition={{ type: "spring", duration: 0.3, bounce: 0 }}
		>
			{copied ? (
				<Check size={12} aria-hidden="true" />
			) : (
				<Copy size={12} aria-hidden="true" />
			)}
		</motion.span>
	</AnimatePresence>
);

/**
 * A detail page's own id, copyable and ellipsised when the column is narrow.
 * The status region is screen-reader only, so it never takes a flex line of
 * its own.
 */
export const IdChip = ({
	id,
	label,
}: {
	id: string;
	/** The button's accessible name, e.g. "Copy customer id". */
	label: string;
}): ReactElement => {
	const [copied, copy] = useCopy();
	return (
		<span className="domain-chip-group">
			<Button
				variant="secondary"
				size="xs"
				className="domain-idchip"
				title={id}
				aria-label={`${label} ${id}`}
				onClick={() => copy(id)}
			>
				<code className="domain-idchip__value" translate="no">
					{id}
				</code>
				<CopyIcon copied={copied} placement="inline-end" />
			</Button>
			<span className="studio-visually-hidden" role="status">
				{copied ? "Copied" : ""}
			</span>
		</span>
	);
};
