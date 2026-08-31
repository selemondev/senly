# @senly/ui

`@senly/ui` provides accessible React components for Senly applications.

The package keeps visual styles under consumer control. Each component accepts native React properties and forwards its ref when applicable.

## Install

Install the package and its React peer dependency:

```sh
bun add @senly/ui react
```

The package requires React 18.2 or a later version.

## Use

Import components and their property types from the package root:

```tsx
import { Button } from "@senly/ui";
import type { ButtonProps } from "@senly/ui";

const saveButtonProps: ButtonProps = {
  className: "primary-action",
};

export function SaveAction() {
  return <Button {...saveButtonProps}>Save</Button>;
}
```

## Components

### Button

`Button` renders a native `button` element. It uses `type="button"` by default to prevent an unintended form submission.

Pass `type="submit"` when the button submits a form. Native button properties, event handlers, classes, children, and refs pass to the element.

## Development

Run these commands from the repository root:

```sh
bun --filter @senly/ui check
bun --filter @senly/ui build
bun --filter @senly/ui pack:dry-run
```

The build creates an ESM bundle and TypeScript declarations in `packages/ui/dist`.
