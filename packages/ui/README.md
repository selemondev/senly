<p align="center">
  <a href="https://senly.dev"><img src="https://senly.dev/logo-mark.svg" alt="Senly" width="88" /></a>
</p>

<h1 align="center">Senly UI</h1>

<p align="center">
  Render accessible interface primitives with shared CSS custom properties in React, Vue, and Svelte 5 applications.
</p>

<p align="center">
  <a href="https://senly.dev/docs/senly-ui"><strong>Documentation</strong></a> ·
  <a href="https://github.com/selemondev/senly/tree/dev/packages/ui">Source</a> ·
  <a href="https://github.com/selemondev/senly/issues/new">Report a bug</a>
</p>

## Requirements

| Framework | Minimum version | Core peer dependency        |
| --------- | --------------- | --------------------------- |
| React     | `18.2.0`        | `@base-ui/react` (`^1.9.0`) |
| Vue       | `3.5.0`         | `reka-ui` (`^2.11.0`)       |
| Svelte    | `5.57.0`        | `bits-ui` (`^2.20.6`)       |

Each framework peer dependency is optional. Install only the library for the active framework. Use a bundler or runtime that processes `.css` imports, such as Vite, Next.js, Nuxt, SvelteKit, Astro, or Bun.

## Quick start

Install Senly UI with the primitive library for React. Replace `@base-ui/react` with `reka-ui` for Vue or `bits-ui` for Svelte.

| Package manager | Command                                      |
| --------------- | -------------------------------------------- |
| npm             | `npm install @senlys/ui@next @base-ui/react` |
| pnpm            | `pnpm add @senlys/ui@next @base-ui/react`    |
| Yarn            | `yarn add @senlys/ui@next @base-ui/react`    |
| Bun             | `bun add @senlys/ui@next @base-ui/react`     |

Import the design tokens stylesheet once at the application root (`src/main.tsx`, `app/layout.tsx`, `src/main.ts`, or `src/routes/+layout.ts`) to load `Inter Variable` and light and dark `--senly-*` tokens.

`src/main.tsx`

```ts
import "@senlys/ui/tokens.css";
```

## Render a button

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

## Framework entry points

| Entry point                                               | Framework or purpose                                               |
| --------------------------------------------------------- | ------------------------------------------------------------------ |
| `@senlys/ui/react/<component>`                            | React component subpath such as `@senlys/ui/react/button`          |
| `@senlys/ui/vue/<component>`                              | Vue component subpath such as `@senlys/ui/vue/button`              |
| `@senlys/ui/svelte/<component>`                           | Svelte 5 component subpath such as `@senlys/ui/svelte/button`      |
| `@senlys/ui/react`, `@senlys/ui/vue`, `@senlys/ui/svelte` | `cn` class-merging helper for each framework                       |
| `@senlys/ui/tokens.css`                                   | Light and dark `--senly-*` design tokens and `Inter Variable` font |
| `@senlys/ui/css/<component>.css`                          | Standalone component stylesheet without JavaScript                 |

## Theme overrides

Import the tokens stylesheet first, then override `--senly-*` custom properties globally or on a container. Add `.dark` or `data-senly-theme="dark"` on `<html>` or a wrapper element to activate dark mode.

`src/app.css`

```css
@import "@senlys/ui/tokens.css";

.billing-form {
	--senly-radius-control: 0.75rem;
	--senly-color-primary: #0f766e;
	--senly-color-primary-foreground: #ffffff;
}
```

Components inside `.billing-form` that read `--senly-color-primary`, `--senly-color-primary-foreground`, and `--senly-radius-control` render with the updated primary color and control radius.

## Documentation

- [Senly UI overview](https://senly.dev/docs/senly-ui)
- [Installation](https://senly.dev/docs/senly-ui/installation)
- [Theming](https://senly.dev/docs/senly-ui/theming)
- [Tokens](https://senly.dev/docs/senly-ui/tokens)
- [Server rendering](https://senly.dev/docs/senly-ui/guides/server-rendering)
- [Use with billing components](https://senly.dev/docs/senly-ui/guides/with-billing-components)

## License

This package is open-source software under the [MIT license](https://github.com/selemondev/senly/blob/dev/packages/ui/LICENSE). © 2026 Senly.
