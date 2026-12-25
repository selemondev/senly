<p align="center">
  <a href="https://senly.dev">
    <img src="https://senly.dev/logo-mark.svg" alt="Senly" width="88" />
  </a>
</p>

<h1 align="center">Senly UI</h1>

<p align="center">
  Build forms and dialogs for React, Vue, and Svelte.
</p>

<p align="center">
  <a href="https://senly.dev/docs/senly-ui">Documentation</a> ·
  <a href="https://github.com/selemondev/senly/tree/dev/packages/ui">Source</a> ·
  <a href="https://senly.dev">Senly</a>
</p>

## Introduction

Senly UI provides reusable controls for React, Vue, and Svelte. Use the same colors, typography, and spacing across your app.

## Features

- **[Buttons](https://senly.dev/docs/senly-ui)** · Show progress and prevent repeat submissions while a form saves.
- **[Design tokens](https://senly.dev/docs/senly-ui/tokens)** · Load light and dark `--senly-*` tokens and `Inter Variable`.
- **[Theme overrides](https://senly.dev/docs/senly-ui/theming)** · Override `--senly-*` properties and switch dark mode with `.dark` or `data-senly-theme="dark"`.
- **[Standalone CSS](https://senly.dev/docs/senly-ui/installation)** · Load standalone component stylesheets without JavaScript.

## Getting Started

Use React 18.2 or later, Vue 3.5 or later, or Svelte 5.57 or later with a build tool that supports CSS imports. The example uses React. For Vue, replace `@base-ui/react` with `reka-ui`. For Svelte, use `bits-ui`.

```sh
npm install @senlys/ui@next @base-ui/react
```

<details>
<summary>pnpm, Yarn, or Bun</summary>

- pnpm · `pnpm add @senlys/ui@next @base-ui/react`
- Yarn · `yarn add @senlys/ui@next @base-ui/react`
- Bun · `bun add @senlys/ui@next @base-ui/react`

</details>

Import the design tokens stylesheet once at the application root (`src/main.tsx`, `app/layout.tsx`, `src/main.ts`, or `src/routes/+layout.ts`) to load `Inter Variable` and light and dark `--senly-*` tokens.

`src/main.tsx`

```ts
import "@senlys/ui/tokens.css";
```

Choose the component import for your framework in the [installation guide](https://senly.dev/docs/senly-ui/installation).

<details>
<summary>Render a button</summary>

Import each component from the matching framework subpath. Render `SaveButton` inside a `<form>` element.

`src/save-button.tsx`

```tsx
import { Button } from "@senlys/ui/react/button";

export function SaveButton({ saving = false }: { saving?: boolean }) {
	return (
		<Button type="submit" variant="default" pending={saving}>
			Save changes
		</Button>
	);
}
```

Inside a `<form>`, when a customer activates the button while `saving` is `false`, the browser submits the form. While `saving` is `true`, `Button` displays a spinner, blocks repeat submission, sets `aria-busy`, and keeps keyboard focus on the button.

Import only the entry point that matches the active framework. For Vite server-side rendering configuration, follow the [Server rendering guide](https://senly.dev/docs/senly-ui/guides/server-rendering).

</details>

## Contributing

Open an [issue](https://github.com/selemondev/senly/issues) to report a bug or request a feature.

## License

[MIT](LICENSE) © 2026 Selemon Brahanu.
