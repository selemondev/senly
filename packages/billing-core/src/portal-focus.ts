export function portalConfirmationFallback(
	trigger: HTMLButtonElement | null | undefined,
) {
	const panel = trigger?.closest<HTMLElement>(".senly-customer-portal__panel");
	if (!trigger || !panel) return;
	const section = panel.dataset.section;
	const page = trigger.ownerDocument;
	return () => {
		queueMicrotask(() => {
			if (
				trigger.isConnected ||
				!panel.isConnected ||
				panel.dataset.section !== section ||
				page.activeElement !== page.body
			)
				return;
			panel
				.closest(".senly-customer-portal__main")
				?.querySelector<HTMLElement>(".senly-customer-portal__pane-title")
				?.focus({ preventScroll: true });
		});
	};
}
