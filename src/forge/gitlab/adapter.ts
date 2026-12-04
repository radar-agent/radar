// The GitLab adapter (src/forge/adapter.ts): recognised, not followed. A repo on a connected GitLab host is known to be
// there (its branches push, `radar doctor` says so), but Radar opens and follows no merge requests on it yet
// (docs/plans/machines.md).
import type { ForgeAdapter } from "../adapter.ts";
import { ForgeError } from "../forge.ts";

const notYet = (): never => {
  throw new ForgeError("Radar doesn't follow GitLab merge requests yet (its branches still push)");
};

export const gitlab: ForgeAdapter = {
  name: "gitlab",
  kinds: ["gitlab"],
  label: () => "GitLab",
  follows: false,
  auth: "token",
  nested: true,
  rateLimited: false,
  hookEvents: "",
  connect: notYet,
  who: notYet,
};
