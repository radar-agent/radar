// `radar machine add <name>`: add a worker machine: prints a join code (good for 10 minutes) to run on it.
import { local } from "../../../lib/time.ts";
import { addMachine, hubAddresses } from "../../../machines/trust.ts";
import { need } from "../../args.ts";
import { defineCommand } from "../../command.ts";
import { out } from "../../output.ts";

export default defineCommand({
  name: "machine add",
  help: "radar machine add <name>       add a worker machine: prints a join code (good for 10 minutes) to run on it",
  context: { proc: "cli", console: "info" },
  run: (c, a) => {
    const name = a.pos[0];
    const r = addMachine(c, c.actor, need(name, "a name for the machine, e.g. gpu-box"));
    return out(
      [
        `On ${name}, with Radar installed (Node, git, and the agents you want it to run):`,
        "",
        `  radar node join ${r.code}`,
        "  radar node run",
        "",
        `The code is good until ${local(r.expires, "time")} and works once. It points at ${r.url}${c.cfg.hubUrl ? "" : " (set hubUrl in config if the machine reaches this one by another name)"}.`,
        ...(!c.cfg.hubUrl && hubAddresses(c.cfg.hubPort).length > 1
          ? [
              "",
              `Careful: this machine has several addresses (${hubAddresses(c.cfg.hubPort).join(", ")}), and the code uses the first. If ${name} reaches it by another (a VPN's, Wi-Fi rather than Ethernet), set hubUrl to that one (radar patch config config --hubUrl https://<address>:${c.cfg.hubPort}) and make a new code. radar node join says so if it can't reach the hub.`,
            ]
          : []),
        "This machine must be running the hub (radar hub, or radar, which opens it) for the machine to reach it.",
      ].join("\n"),
    );
  },
});
