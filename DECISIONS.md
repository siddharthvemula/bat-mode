# Design decisions

A running log of choices made while building Bat Mode, and why. Newest at the bottom of each section.

## Phase 0: setup
- **Toolchain:** Vite 8 + TypeScript 7 (strict) + Vitest 5, nothing else. `node_modules` is about 75 MB after install.
  TypeScript 7 is the latest release on npm; it is used only for type-checking (`tsc --noEmit`),
  and Vite does the actual compiling.
- **`vite.config.ts` is not type-checked by `tsc`.** Type-checking it would need `@types/node`, an
  extra dependency. Vite loads the config itself, so this costs nothing.
- **Multi-page app:** each page (`index`, `test`, `collect`, `train`, `eval`) is a separate HTML
  entry in `vite.config.ts`, so the production build is a plain static folder (`dist/`) that
  Vercel or any static host can serve.
- **GitHub repo created in Phase 0** (at Sid's request) and pushed after every phase.
