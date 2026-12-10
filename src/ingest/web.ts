// The ingest module's web route: a file dropped on the page goes to the drop folder; the conductor's ingest tab reads
// it, so the request returns at once instead of waiting a minute for the model.
import { randomBytes } from "node:crypto";
import { renameSync, writeFileSync } from "node:fs";
import { basename, extname, join } from "node:path";
import { event } from "../data/db.ts";
import { nowMs } from "../lib/time.ts";
import { HttpError, type UiRoute } from "../ui/routes.ts";
import { ensureDropDir } from "./ingest.ts";
import { FORMATS } from "./read.ts";

export const ROUTES: UiRoute[] = [
  {
    method: "POST",
    path: "/api/ingest",
    handle: async ({ c, actor, body }) => {
      const b = await body(40_000_000);
      const name = basename(String(b.name ?? ""))
        .replace(/[^\w.@() -]+/g, "_")
        .slice(0, 120);
      const ext = extname(name).toLowerCase();
      if (!name || !FORMATS.includes(ext)) throw new HttpError(400, `Radar reads ${FORMATS.join(", ")} files`);
      const data = Buffer.from(String(b.data ?? ""), "base64");
      if (data.length < 40) throw new HttpError(400, "that file is empty");
      const dir = ensureDropDir(c.home);
      const tmp = join(dir, `.${randomBytes(4).toString("hex")}.tmp`);
      writeFileSync(tmp, data);
      renameSync(tmp, join(dir, `${nowMs().toString(36)}-${name}`)); // a unique name: two files called notes.txt both arrive
      event(c.db, actor, "file_dropped", null, { file: name, bytes: data.length });
      return { message: `Got ${name}. Radar reads it within a minute or two; what it finds shows up in Memory and the inbox.` };
    },
  },
];
