<p align="center">
  <a href="https://senly.dev">
    <img src="https://senly.dev/logo-mark.svg" alt="Senly" width="88" />
  </a>
</p>

<h1 align="center">Senly Svelte</h1>

<p align="center">
  Billing components for Svelte 5.
</p>

<p align="center">
  <a href="https://senly.dev/docs/ui/svelte">Documentation</a> ·
  <a href="https://github.com/selemondev/senly/tree/dev/packages/svelte">Source</a> ·
  <a href="https://senly.dev">Senly</a>
</p>

## Introduction

Senly Svelte includes pricing tables, checkout forms, and usage reports for Svelte apps.

## Features

- **[Plans](https://senly.dev/docs/ui/pricing-table)** · Show monthly and yearly prices for each plan.
- **[Invoices](https://senly.dev/docs/ui/customer-portal)** · Review individual charges on an invoice.
- **[Usage alerts](https://senly.dev/docs/usage-limits)** · Customers can choose when to receive a warning by email or text.
- **[Checkout](https://senly.dev/docs/ui/checkout)** · Display the payment status while customers wait for confirmation.

## Getting Started

### Installation

Use Svelte 5.57 or later and a build tool that supports CSS imports.

```sh
npm install @senlys/svelte@next
```

<details>
<summary>pnpm, Yarn, or Bun</summary>

- pnpm · `pnpm add @senlys/svelte@next`
- Yarn · `yarn add @senlys/svelte@next`
- Bun · `bun add @senlys/svelte@next`

</details>

### Basic Usage

`src/lib/Usage.svelte`

```svelte
<script lang="ts">
	import "@senlys/svelte/styles.css";
	import { UsageMeters } from "@senlys/svelte";

	const meters = [
		{ id: "storage", name: "Storage", used: 4, limit: 10, unit: "GB" },
	];
</script>

<UsageMeters {meters} />
```

## Contributing

Contributions are welcome. [Report a bug or request a feature](https://github.com/selemondev/senly/issues).

To change code or docs, follow the [contributing guide](https://github.com/selemondev/senly/blob/dev/CONTRIBUTING.md) and open a pull request against `dev`.

## License

[MIT](LICENSE) © 2026 Selemon Brahanu.
