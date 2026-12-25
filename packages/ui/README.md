<p align="center">
  <a href="https://senly.dev">
    <img src="https://senly.dev/logo-mark.svg" alt="Senly" width="88" />
  </a>
</p>

<h1 align="center">Senly UI</h1>

<p align="center">
  Buttons, forms, and dialogs for React, Vue, and Svelte.
</p>

<p align="center">
  <a href="https://senly.dev/docs/senly-ui">Documentation</a> ·
  <a href="https://github.com/selemondev/senly/tree/dev/packages/ui">Source</a> ·
  <a href="https://senly.dev">Senly</a>
</p>

## Introduction

Senly UI includes buttons, form controls, and dialogs for custom billing pages.

## Features

- **[Buttons](https://senly.dev/docs/senly-ui)** · Show progress and prevent a second click while a form saves.
- **[Themes](https://senly.dev/docs/senly-ui/tokens)** · Set colors, fonts, and spacing across the app.
- **[Dark mode](https://senly.dev/docs/senly-ui/theming)** · Switch between light and dark themes.
- **[Stylesheets](https://senly.dev/docs/senly-ui/installation)** · Use component styles without JavaScript.

## Getting Started

### Installation

Use React 18.2 or later, Vue 3.5 or later, or Svelte 5.57 or later with a build tool that supports CSS imports.

```sh
npm install @senlys/ui@next @base-ui/react
```

<details>
<summary>pnpm, Yarn, or Bun</summary>

- pnpm · `pnpm add @senlys/ui@next @base-ui/react`
- Yarn · `yarn add @senlys/ui@next @base-ui/react`
- Bun · `bun add @senlys/ui@next @base-ui/react`

</details>

For Vue, replace `@base-ui/react` with `reka-ui`. For Svelte, use `bits-ui`.

### Basic Usage

`src/save-button.tsx`

```tsx
import "@senlys/ui/tokens.css";
import { Button } from "@senlys/ui/react/button";

export function SaveButton() {
	return <Button type="submit">Save changes</Button>;
}
```

## Contributing

Contributions are welcome. [Report a bug or request a feature](https://github.com/selemondev/senly/issues).

To change code or docs, follow the [contributing guide](https://github.com/selemondev/senly/blob/dev/CONTRIBUTING.md) and open a pull request against `dev`.

## License

[MIT](LICENSE) © 2026 Selemon Brahanu.
