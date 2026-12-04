// `radar registry add <host>`: where installs get a private registry's token (src/pool/registries.ts).
import { addRegistry, normalHost } from "../../../pool/registries.ts";
import { flag, need, UsageError } from "../../args.ts";
import { defineCommand } from "../../command.ts";
import { out } from "../../output.ts";

export default defineCommand({
  name: "registry add",
  help: 'radar registry add <host> --secret NAME | --token-command "gh auth token" | --token-env VAR   credentials for private packages',
  context: { proc: "registry", console: "off" },
  run: (c, a) => {
    const h = normalHost(need(a.pos[0], "registry host, e.g. npm.pkg.github.com"));
    const cmd = flag(a, "token-command");
    const envVar = flag(a, "token-env");
    const secret = flag(a, "secret");
    if ([cmd, envVar, secret].filter(Boolean).length !== 1)
      throw new UsageError(
        'give one of --secret NAME (a token in Radar\'s vault: radar secret set NAME), --token-command "<command that prints the token>" or --token-env <VAR>',
      );
    const entry = secret
      ? { host: h, tokenSecret: secret }
      : cmd
        ? { host: h, tokenCommand: cmd.trim().split(/\s+/) }
        : { host: h, tokenEnv: envVar as string };
    const ok = addRegistry(c.home, c.db, c.cfg.registries, entry);
    return out(
      `${h}: installs get its token from ${secret ? `the vault (${secret})` : cmd ? `\`${cmd}\`` : `$${envVar}`}${ok ? " (checked: it returned a token)" : ", but that gave no token right now (radar now says why)"}.\nThe token is never written down; Radar fetches it each time.`,
    );
  },
});
