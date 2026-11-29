import { posix } from "node:path";

import { pageFile } from "./checkout";
import { billingFile, importPath, mountFile, routeDir } from "./shared";
import type { FrameworkTemplate } from "./types";

export const sveltekit: FrameworkTemplate = (ctx) => {
	const ext = ctx.ts ? "ts" : "js";
	const billing = billingFile(ctx, `src/lib/server/billing.${ext}`, "socket");
	const route = posix.join(
		"src/routes",
		routeDir(ctx.basePath),
		`[...path]/+server.${ext}`,
	);
	const from = billing.path.startsWith("src/lib/")
		? `$lib/${billing.path.slice("src/lib/".length).replace(/\.[jt]s$/, "")}`
		: importPath(route, billing.path);
	const content = ctx.ts
		? `import { billing } from "${from}";
import type { RequestHandler } from "./$types";

export const fallback: RequestHandler = ({
  request,
  getClientAddress,
}) =>
  billing.handler(request, { remoteAddress: getClientAddress() });
`
		: `import { billing } from "${from}";

export const fallback = ({ request, getClientAddress }) =>
  billing.handler(request, { remoteAddress: getClientAddress() });
`;
	const checkout = pageFile(
		"src/routes/checkout/[token]/+page.svelte",
		`<script${ctx.ts ? ' lang="ts"' : ""}>
  import { page } from "$app/state";
  import { Checkout, ${ctx.ts ? "type CheckoutClient, " : ""}createCheckoutClient } from "@senly/svelte";
  import "@senly/svelte/styles.css";

  let client${ctx.ts ? ": CheckoutClient | null" : ""} = $state(null);

  $effect(() => {
    const next = createCheckoutClient({
      apiURL: ${JSON.stringify(ctx.basePath)},
      token: page.params.token ?? "",
    });
    client = next;
    return () => next.destroy();
  });
</script>

<svelte:head>
  <meta name="referrer" content="no-referrer" />
</svelte:head>

<main style="display: grid; justify-items: center; padding: 2rem 1rem">
  {#if client}
    <Checkout {client} merchant={{ name: ${JSON.stringify(ctx.appName)} }} />
  {/if}
</main>
`,
		"@senly/svelte",
	);
	return { files: [billing, mountFile(route, content), checkout] };
};
