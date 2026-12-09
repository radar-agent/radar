// `radar repo env <repo> [NAME=<template>… | NAME --clear]`: variables its agents get once the checkout's services are up.
import { getRepo } from "../../../pool/repos.ts";
import { type Steps, validateEnv } from "../../../pool/steps.ts";
import { perform } from "../../../resources/registry.ts";
import { bool, need, UsageError } from "../../args.ts";
import { defineCommand } from "../../command.ts";
import { out } from "../../output.ts";

export default defineCommand({
  name: "repo env",
  // biome-ignore lint/suspicious/noTemplateCurlyInString: ${VAR} is the env template syntax, shown as typed
  help: "radar repo env <name> [NAME=\"<template>\"… | NAME --clear]   variables its agents get once the checkout's services are up: ${RADAR_PORT_BASE} and the checkout's other variables, {port:<service>:<port>} for a port compose published",
  context: { proc: "cli", console: "info" },
  run: (c, a) => {
    const repo = getRepo(c.db, need(a.pos[0], "repo name"));
    const say = (env: Record<string, string>) =>
      out(
        Object.entries(env)
          .map(([k, v]) => `${k}=${v}`)
          .join("\n") ||
          `${repo.name}: no variables for its agents. radar repo env ${repo.name} DATABASE_URL="postgresql://postgres:postgres@localhost:\${RADAR_PORT_BASE}/app" adds one.`,
      );
    const args = a.pos.slice(1);
    if (!args.length) return say(repo.steps.env ?? {});
    const env: Record<string, string> = { ...(repo.steps.env ?? {}) };
    if (bool(a, "clear")) for (const name of args) delete env[name];
    else
      for (const arg of args) {
        const at = arg.indexOf("=");
        if (at < 1) throw new UsageError(`${arg}: give NAME=<template>, or NAME --clear`);
        env[arg.slice(0, at)] = arg.slice(at + 1);
      }
    validateEnv(env);
    const { env: _old, ...rest } = repo.steps;
    const next: Steps = Object.keys(env).length ? { ...rest, env } : rest;
    perform(c, "repo", "patch", { id: repo.name, input: { steps: JSON.stringify(next) } });
    return say(env);
  },
});
