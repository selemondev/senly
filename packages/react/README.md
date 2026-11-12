# @senly/react

Billing components for Senly apps: `Checkout`, `PricingTable`, `CustomerPortal`, `Invoices`, `UsageMeters` and `UsageChart`.
They render the data you pass and report actions through callbacks, so you connect them to your own Senly routes.

```tsx
import "@senly/react/styles.css";
import { PricingTable } from "@senly/react";
```

## Server rendering

The components import CSS from `@senly/ui`, which plain Node cannot load. Server rendering needs a bundler or runtime that handles CSS imports, such as Bun or Vite.

Vite SSR loads packages from `node_modules` through Node. Listing both packages keeps them in the Vite build:

```ts title="vite.config.ts"
export default defineConfig({
	ssr: { noExternal: ["@senly/react", "@senly/ui"] },
});
```
