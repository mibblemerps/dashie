# Commits

- Almost all changes should be committed directly to `main`.
  - Very large changes (refactors, large feature changes) or new modules can be committed to a separate branch.
  - If unsure whether to commit to a branch or not; ask.
- Pushing to `main` deploys automatically.
- Don't automatically commit after making changes.

# Modules

- A module lives in `src/modules/<id>/` with `server.ts`, `client.ts`, optionally `types.ts` for the shared data shape, and its own CSS
- It must be added to both `src/modules/registry.server.ts` and `registry.client.ts`, and the id must match.
- Background modules (no UI, server-only, via `defineBackgroundModule`) have just `server.ts` and go in `registry.server.ts` only.
- Only call setImportance when importance has meaningfully changed, because every call triggers a re-layout. Use importanceSetting() for importance settings so they all look the same.
- The standard theme classes and variables are listed at the top of `public/themes/default.css`.
- Be mindful that modules may be displayed a varying sizes and aspect ratios.
