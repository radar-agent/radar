### Fixed

- A small model's change is no longer sent back for touching files its plan names when the plan writes them from a folder below the repository's root (`domains/cart/total.ts` for `apps/web/src/domains/cart/total.ts`). A plan path with a folder in it matches the end of a file's path at a folder boundary; a bare file name still matches only at the root. Planners are told to write paths from the root.
