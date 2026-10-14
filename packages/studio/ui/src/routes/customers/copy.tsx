import { Button } from "@senly/ui/button";
import { Check, Copy } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { useEffect, useState } from "react";
import type { ReactElement } from "react";

const COPIED_MS = 1600;

export const writeClipboard = async (value: string): Promise<boolean> => {
	try {
		await navigator.clipboard.writeText(value);
		return true;
	} catch {}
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

export const CopyIcon = ({
	copied,
	placement,
}: {
	copied: boolean;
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

export const IdChip = ({
	id,
	label,
}: {
	id: string;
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
