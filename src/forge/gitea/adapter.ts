// The Forgejo and Gitea adapter (src/forge/adapter.ts): one REST API, two kinds that differ in a few things (see
// GiteaForge's caps), reached with an API token from Radar's vault.
import type { ForgeAdapter } from "../adapter.ts";
import { ForgeError } from "../forge.ts";
import { GiteaForge } from "./gitea.ts";

const kindOf = (k: string): "forgejo" | "gitea" => {
  if (k !== "forgejo" && k !== "gitea") throw new ForgeError(`the Forgejo and Gitea adapter doesn't serve ${k}`);
  return k;
};
const forge = (o: { kind: string; host: string; url?: string; token?: string }) => {
  if (!o.token) throw new ForgeError(`${o.host}: Radar has no token for it`);
  return new GiteaForge({ host: o.host, url: o.url, token: o.token, kind: kindOf(o.kind) });
};

export const gitea: ForgeAdapter = {
  name: "gitea",
  kinds: ["forgejo", "gitea"],
  label: (k) => (k === "gitea" ? "Gitea" : "Forgejo"),
  follows: true,
  auth: "token",
  nested: false,
  rateLimited: false,
  hookEvents: "pull request, pull request review, pull request comment, and status (or workflow run)",
  hookNote: "Forgejo and Gitea send webhooks to your own network only when their app.ini allows it: [webhook] ALLOWED_HOST_LIST = private.",
  setup:
    "Make an API token in the server (Settings → Applications) for the account Radar acts as, with read and write access to repositories and issues. Radar checks it before saving, and keeps it in its vault.",
  connect: forge,
  who: (o) => forge(o).who(),
};
