import type { UsageAlertChannel, UsageAlertsValue } from "@senly/billing-core";
import { UsageAlerts as ReactAlerts } from "@senly/react";
import { UsageAlerts as SvelteAlerts } from "@senly/svelte";
import { UsageAlerts as VueAlerts } from "@senly/vue";
import { createElement } from "react";
import { createRoot } from "react-dom/client";
import { mount, unmount } from "svelte";
import { createApp, h } from "vue";

export function mountUsageAlerts(
	framework: "react" | "vue" | "svelte",
	target: HTMLElement,
	search: string,
) {
	const params = new URLSearchParams(search);
	const plugins = params.getAll("channel");
	const channels: UsageAlertChannel[] | undefined =
		params.has("sms") || plugins.length
			? ["email", ...(params.has("sms") ? ["sms"] : []), ...plugins]
			: undefined;
	const defaultValue: UsageAlertsValue = {
		rules: { api: { thresholds: [80], custom: null, stopAtLimit: false } },
		channels: params.has("saved-sms") ? ["email", "sms"] : ["email"],
	};
	let fail = params.has("fail-once");
	const props = {
		meters: [
			{ id: "api", name: "API calls", used: 4200, limit: 10000, unit: "calls" },
		],
		channels,
		defaultValue,
		labels: {
			channelName: (channel: UsageAlertChannel) =>
				channel === "@acme/chat" ? "Team chat" : undefined,
		},
		async onSave(value: UsageAlertsValue) {
			await new Promise((resolve) => setTimeout(resolve, 300));
			if (fail) {
				fail = false;
				throw new Error("Offline");
			}
			sessionStorage.setItem("fixture-usage-alerts", JSON.stringify(value));
		},
	};
	if (framework === "vue") {
		const app = createApp({ render: () => h(VueAlerts, props) });
		app.mount(target);
		return () => app.unmount();
	}
	if (framework === "svelte") {
		const instance = mount(SvelteAlerts, { target, props });
		return () => {
			void unmount(instance);
		};
	}
	const root = createRoot(target);
	root.render(createElement(ReactAlerts, props));
	return () => root.unmount();
}
