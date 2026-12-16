# Named migrations

Every change to the core's database schema is a file of its own in this folder, so pull requests that each add one never touch the same lines and merge in any order.

## Adding one

1. Name the file `<YYYYMMDD>-<slug>.ts`, with today's date and a few lowercase words joined by `-`: `20261216-stream-defaults.ts`. The name is the migration's identity for ever: never rename it once it has merged.
2. Export the SQL as the file's default:

   ```ts
   // What it adds, and why, in a line or two.
   export default `
     ALTER TABLE streams ADD COLUMN defaults TEXT NOT NULL DEFAULT '{}';
   `;
   ```

3. Change the table's adapter in `src/data/tables/` to match (a new table gets one; see `CONTRIBUTING.md`). `test/data-contract.test.ts` fails until they agree.

That's all: nothing lists the files. A module's migrations work the same way, in its own `src/<module>/data/migrations/` folder, which its `module.ts` gives to `MODULE_SCHEMA` (`new URL("./data/migrations/", import.meta.url)`).

## How they run

`openDb` (`src/data/db.ts`) applies, in order: the positional migrations (`MIGRATIONS` in `src/data/schema.ts`, by `PRAGMA user_version`), then this folder's files in name order, then each module's positional and named ones. Each named migration runs once, in its own transaction, and is recorded by name in `schema_migrations` (a module's as `<module>/<name>`). A database that already has every positional migration simply picks up the named ones it hasn't run.

The files are TypeScript so they run the three ways Radar does with no extra step: from `src/` (Node strips the types), from `dist/` after `pnpm build` (tsc compiles them with everything else) and from the npm package (which ships `dist/`).

## Rules

- **Independent.** Name order is only a tiebreak between pull requests that don't know about each other, so a migration must not depend on another one that hasn't merged yet: two that are open at once may land in either order, and every database must end up the same. Build on a migration only once it's on `main`.
- **Never edited once merged.** A database that ran it won't run it again. If it was edited anyway, `openDb` notices the changed text and adds the tables, columns and indexes a fresh build has (`repairSchema`), and `radar doctor` reports what it can't add; a fix is a new migration.
- **Additive where you can.** Adding tables, nullable or defaulted columns and indexes is safe while old processes still run; a rename or a drop needs every long-running process restarted.
- **The positional lists are frozen.** `MIGRATIONS` and each module's list stay exactly as they shipped, because live databases are counted against them. `test/named-migrations.test.ts` fails if one grows or changes.
