// Ordered folders: a repo setting (`ordered_paths`, the folders whose entries must land in the order of their names,
// such as migrations), and the conflict a PR has when it adds an entry there that sorts before one its base already has
// (PR_CLASHES): the PR isn't ready to merge, and its rounds rename the entry. Without this module the setting is gone
// and such a PR reads as the git host says.

import { MODULE_SCHEMA } from "../data/schema.ts";
import type { Module } from "../lib/modules.ts";
import { nowMs } from "../lib/time.ts";
import { PR_CLASHES } from "../prs/prs.ts";
import { RESOURCE_FIELDS, ResourceError } from "../resources/registry.ts";
import * as orderedPaths from "./data/ordered-paths.ts";
import { clashes, folder, folderProblem } from "./ordered.ts";

const pathsOf = (v: unknown): string[] => (Array.isArray(v) ? v.map(String) : []);

export default {
  id: "ordered",
  doc: "folders whose entries must land in the order of their names (migrations): a PR whose entry now sorts before one on its base isn't ready, and its rounds rename it",
  register() {
    MODULE_SCHEMA.add(new URL("./data/migrations/", import.meta.url));
    RESOURCE_FIELDS.add({
      resource: "repo",
      fields: {
        ordered_paths: {
          type: "list",
          access: "rw",
          virtual: true,
          doc: "folders (from the repo's root) whose entries must land in the order of their names, such as db/migrations (the ordered module): a PR adding one that sorts before an entry its base has conflicts with the base, and its rounds rename it; empty to stop",
        },
      },
      check: (_c, v) => {
        for (const p of pathsOf(v.ordered_paths)) {
          const why = folderProblem(p);
          if (why) throw new ResourceError(`ordered_paths: ${why}`);
        }
      },
      apply: (c, id, v) => {
        const paths = [...new Set(pathsOf(v.ordered_paths).map(folder))];
        if (paths.length) orderedPaths.put(c.db, { repo: id, paths, by: c.actor, at: nowMs() });
        else orderedPaths.remove(c.db, id);
      },
      read: (c, id) => ({ ordered_paths: orderedPaths.get(c.db, id)?.paths ?? [] }),
    });
    PR_CLASHES.add({
      by: "ordered",
      find: (c, pr) => clashes(c.repo, orderedPaths.get(c.db, c.repo.name)?.paths ?? [], pr),
    });
  },
} satisfies Module;
