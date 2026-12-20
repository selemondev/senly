export function trackTabIndicator(indicator: HTMLElement) {
	const list = indicator.parentElement;
	if (!list) return;

	const update = () => {
		const tab = list.querySelector<HTMLElement>(
			':scope > [role="tab"][aria-selected="true"]',
		);
		indicator.style.setProperty(
			"--active-tab-left",
			`${tab?.offsetLeft ?? 0}px`,
		);
		indicator.style.setProperty(
			"--active-tab-width",
			`${tab?.offsetWidth ?? 0}px`,
		);
		indicator.style.setProperty(
			"--active-tab-height",
			`${tab?.offsetHeight ?? 0}px`,
		);
	};

	const sizes = new ResizeObserver(update);
	const observeTabs = () => {
		sizes.disconnect();
		sizes.observe(list);
		for (const tab of list.querySelectorAll(':scope > [role="tab"]'))
			sizes.observe(tab);
		update();
	};

	const changes = new MutationObserver((records) => {
		if (records.some((record) => record.type === "childList")) observeTabs();
		else update();
	});
	changes.observe(list, {
		childList: true,
		subtree: true,
		attributes: true,
		attributeFilter: ["aria-selected"],
	});
	observeTabs();
	return () => {
		changes.disconnect();
		sizes.disconnect();
	};
}
