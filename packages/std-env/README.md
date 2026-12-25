<p align="center">
  <a href="https://senly.dev"><img src="https://senly.dev/logo-mark.svg" alt="Senly" width="88" /></a>
</p>

<h1 align="center">Senly Environment</h1>

<p align="center">
  Read environment variables, detect runtimes, and share terminal and logging helpers across Senly packages.
</p>

<p align="center">
  <a href="https://senly.dev/docs/configuration"><strong>Documentation</strong></a>
  ·
  <a href="https://github.com/selemondev/senly/tree/dev/packages/std-env">Source</a>
  ·
  <a href="https://github.com/selemondev/senly/issues/new">Report a bug</a>
</p>

The Environment package is private to the Senly workspace and has no standalone install.

## Read an environment variable

Read an optional environment variable across runtimes with `getEnvVar`.

`read-env.ts`

```ts
import { getEnvVar } from "@senly/std-env";

const environment = getEnvVar("NODE_ENV");
console.log(environment);
```

The example prints the value of `NODE_ENV` when set, or `undefined` when the variable is absent. Enforce required environment variables in the calling package, and never print secrets or credentials to logs or terminal output.

## Source files

- [`env.ts`](./src/env.ts)
- [`errors.ts`](./src/errors.ts)
- [`logger.ts`](./src/logger.ts)
- [`color-depth.ts`](./src/color-depth.ts)

## Documentation

- [Environments](https://senly.dev/docs/concepts/environments)
- [CLI environment variables](https://senly.dev/docs/cli/environment-variables)

## License

This package is open-source software under the [MIT license](https://github.com/selemondev/senly/blob/dev/packages/std-env/LICENSE). © 2026 Senly.
