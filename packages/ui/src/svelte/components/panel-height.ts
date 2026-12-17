import type { Attachment } from "svelte/attachments";

export function trackHeight(
	set: (height: number) => void,
): Attachment<HTMLElement> {
	return (node) => {
		set(node.offsetHeight);
		const observer = new ResizeObserver(() => set(node.offsetHeight));
		observer.observe(node);
		return () => observer.disconnect();
	};
}
