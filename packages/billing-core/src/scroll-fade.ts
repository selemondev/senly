/** Keeps `data-fade-top` and `data-fade-bottom` in sync with the node's scroll position. Returns a cleanup. */
export function attachScrollFade(node: HTMLElement): () => void {
	const update = () => {
		const top = node.scrollTop > 1;
		const bottom = node.scrollTop + node.clientHeight < node.scrollHeight - 1;
		node.toggleAttribute("data-fade-top", top);
		node.toggleAttribute("data-fade-bottom", bottom);
	};
	update();
	node.addEventListener("scroll", update, { passive: true });
	const observer = new ResizeObserver(update);
	observer.observe(node);
	for (const child of node.children) observer.observe(child);
	return () => {
		node.removeEventListener("scroll", update);
		observer.disconnect();
	};
}
