// `radar connect intercom`: the person makes a private app in their workspace's Developer Hub and pastes its access
// token. Radar then learns which teammate the token is (replies and notes are written as them) and the workspace.
import { setSecret } from "../../secrets/vault.ts";
import { type ServiceCtx, ServiceError, type SetupIO } from "../service.ts";
import { INTERCOM_TOKEN, intercom, REGIONS, setIntercomState } from "./api.ts";

export type Me = { id: string; name?: string; email?: string; app?: { id_code?: string; name?: string } };

export async function intercomSetup(c: ServiceCtx, io: SetupIO): Promise<string> {
  if (!io.interactive) throw new ServiceError("run this in a terminal: it asks for the app's token");
  io.say(`Radar reads Intercom with an access token from a private app in your workspace (about two minutes):

  1. The page opening now is Intercom's Developer Hub: New app, name it Radar, choose your workspace, Create.
  2. Configure → Authentication: copy the Access token.
     Its permissions (Edit) need: Read conversations, Read and list users and companies, and, for Radar to write
     replies and notes you approve, Write conversations.
`);
  io.open("https://app.intercom.com/a/apps/_/developer-hub");
  const token = io.ask("Access token", true).trim();
  if (!token) throw new ServiceError("no token given");
  const region = (io.ask("Where your workspace is hosted: us, eu or au (Enter for us)").trim() || "us").toLowerCase();
  if (!REGIONS[region]) throw new ServiceError("us, eu or au");
  setSecret(c, c.actor, INTERCOM_TOKEN, token);
  const me = await intercom<Me>(c, "/me", { region });
  setIntercomState(c.db, {
    admin: me.id,
    adminName: me.name ?? "",
    app: me.app?.id_code ?? "",
    workspace: me.app?.name ?? "",
    region,
  });
  return [
    `Connected to ${me.app?.name ?? "Intercom"} as ${me.name ?? me.id}.`,
    "While the conductor runs, Radar reads customers' new messages every 15 minutes in your working hours, from now on (not the history).",
    "A triage pass turns problems and requests in them into proposals, only on models that don't train on what they're sent; contact details are masked first.",
    "Replies to customers wait for your OK, in your inbox; internal notes go at once.",
  ].join("\n");
}
