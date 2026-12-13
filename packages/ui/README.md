<p align="center">
  <a href="https://beta.senly.dev"><img src="https://beta.senly.dev/logo-mark.svg" alt="Senly" width="88" /></a>
</p>

<h1 align="center">Senly UI</h1>

<p align="center">
  Render accessible interface primitives for React, Vue, and Svelte applications.
</p>

<p align="center">
  <a href="https://beta.senly.dev/docs/senly-ui"><strong>Documentation</strong></a>
  ·
  <a href="https://github.com/selemondev/senly/tree/dev/packages/ui">Source</a>
  ·
  <a href="https://github.com/selemondev/senly/issues/new">Report a bug</a>
</p>

## Quick start

UI supports React, Vue, and Svelte with shared markup and CSS custom properties.

| Package manager | Install                       |
| --------------- | ----------------------------- |
| `npm`           | `npm install @senlys/ui@next` |
| `pnpm`          | `pnpm add @senlys/ui@next`    |
| `Yarn`          | `yarn add @senlys/ui@next`    |
| `Bun`           | `bun add @senlys/ui@next`     |

## Render a button

Import the React button component to render a submit action.

```tsx
import { Button } from "@senlys/ui/react/button";

export function SaveButton() {
	return <Button type="submit">Save</Button>;
}
```

Each component loads scoped styles with no separate stylesheet import. Import only the entry point that matches the active framework. If an application uses Vite server-side rendering, add the UI package to `ssr.noExternal` so Vite processes component stylesheets during server builds.

## Framework entry points

| Import                     | Framework |
| -------------------------- | --------- |
| `@senlys/ui/react/button`  | React     |
| `@senlys/ui/vue/button`    | Vue       |
| `@senlys/ui/svelte/button` | Svelte    |

## Theme overrides

```css
.billing-form {
	--senly-radius-control: 0.75rem;
	--senly-color-primary: #0f766e;
	--senly-color-primary-foreground: #ffffff;
}
```

## Documentation

- [Senly UI overview](https://beta.senly.dev/docs/senly-ui)
- [Theming](https://beta.senly.dev/docs/ui/theming)
- [Stylesheets](https://beta.senly.dev/docs/ui/styles)
- [Server rendering](https://beta.senly.dev/docs/ui/server-rendering)

## License

This package is open-source software under the [MIT license](https://github.com/selemondev/senly/blob/dev/packages/ui/LICENSE). © 2026 Senly.
