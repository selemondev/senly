import { posix } from "node:path";

import { pageFile } from "./checkout";
import { billingFile, mountFile, serverRouteDir } from "./shared";
import type { FrameworkTemplate, TemplateFile } from "./types";

export const nuxt: FrameworkTemplate = (ctx) => {
	const ext = ctx.ts ? "ts" : "js";
	const billing = billingFile(ctx, `server/utils/billing.${ext}`, "socket");
	const route = posix.join(serverRouteDir(ctx.basePath), `[...].${ext}`);
	const appDir = ctx.srcDir ? "app" : "";
	const checkout = pageFile(
		posix.join(appDir, "pages/checkout/[token].vue"),
		`<script setup${ctx.ts ? ' lang="ts"' : ""}>
import { Checkout, ${ctx.ts ? "type CheckoutClient, " : ""}createCheckoutClient } from "@senly/vue";
import "@senly/vue/styles.css";

const route = useRoute();
const client = shallowRef${ctx.ts ? "<CheckoutClient | null>" : ""}(null);

const merchant = { name: ${JSON.stringify(ctx.appName)} };

useHead({ meta: [{ name: "referrer", content: "no-referrer" }] });

onMounted(() => {
  client.value = createCheckoutClient({
    apiURL: ${JSON.stringify(ctx.basePath)},
    token: String(route.params.token),
  });
});

onBeforeUnmount(() => client.value?.destroy());
</script>

<template>
  <main style="display: grid; justify-items: center; padding: 2rem 1rem">
    <Checkout v-if="client" :client="client" :merchant="merchant" />
  </main>
</template>
`,
		"@senly/vue",
	);
	const appPath = posix.join(appDir, "app.vue");
	const app: TemplateFile = {
		path: appPath,
		content: "<template>\n  <NuxtPage />\n</template>\n",
		role: "mount",
		dependencies: [],
		done: (before) => before.includes("<NuxtPage"),
		patch: (before) =>
			/<NuxtWelcome\s*\/>/.test(before)
				? before.replace(/<NuxtWelcome\s*\/>/, "<NuxtPage />")
				: null,
		manual: `Render <NuxtPage /> in ${appPath} so the checkout page at /checkout/<token> shows.`,
	};
	return {
		files: [
			billing,
			mountFile(
				route,
				`import { billing } from "~~/${billing.path.replace(/\.[jt]s$/, "")}";

export default defineEventHandler((event) =>
  billing.handler(toWebRequest(event), {
    remoteAddress: getRequestIP(event),
  }),
);
`,
			),
			checkout,
			app,
		],
	};
};
