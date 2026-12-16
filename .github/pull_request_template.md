## What and why

<!-- What does this change, and what problem does it solve? Link the issue if there is one. -->

## How I checked it

- [ ] `pnpm check` passes (typecheck + tests)
- [ ] New behaviour has a test
- [ ] If it creates files, copies or checkouts: it's bounded (pool, budget or rotation), and repeated failures don't multiply it
- [ ] Docs updated (`docs/site/`, `radar help`, a file in `changes/`) if users will notice the change; `node scripts/docs/check-snippets.ts` passes
