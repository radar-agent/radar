// `radar pr create --title "…" --body "…"|--file f|--from-draft …`: push a ticket's branch and open its PR. A worker
// opens one for its own ticket; the person or the lead name one (--ticket), e.g. one back from review.
import { readFileSync } from "node:fs";
import { dirname } from "node:path";
import { event } from "../../../data/db.ts";
import { PoolFull, slotOfTicket, withCheckout, withCommitCheckout } from "../../../pool/pool.ts";
import { listRepos } from "../../../pool/repos.ts";
import { createPr, PrError, type PushFrom } from "../../../prs/prs.ts";
import { perform } from "../../../resources/registry.ts";
import { draftPath, readDraft } from "../../../tasks/pr-draft.ts";
import { getTicket } from "../../../tasks/tickets.ts";
import { bool, flag, need, UsageError } from "../../args.ts";
import { defineCommand } from "../../command.ts";
import { poolCtx } from "../../context.ts";
import { out } from "../../output.ts";
import { mediaBase, PR_CONTEXT, prCtx } from "./shared.ts";

export default defineCommand({
  name: "pr create",
  help: 'radar pr create --title "…" --body "…"|--file f|--from-draft [--draft] [--base b] [--ticket id]   push this ticket\'s branch and open its PR',
  context: PR_CONTEXT,
  run: (c, a) => {
    const own = process.env.RADAR_TICKET ?? null;
    const named = flag(a, "ticket") ?? null;
    if (named && c.actor.startsWith("agent:worker-") && named !== own)
      throw new PrError("a worker opens a PR only for its own ticket (drop --ticket)");
    const id = own ?? named;
    if (!id) throw new UsageError("radar pr create runs in a worker, or name the ticket: --ticket <id>");
    const ticket = getTicket(c.db, id);
    if (!ticket?.repo) throw new PrError(`${id} has no repo, so no branch to open a PR from`);
    const repo = listRepos(c.db).find((r) => r.name === ticket.repo);
    if (!repo) throw new PrError(`${ticket.repo} isn't one of Radar's repos`);
    const fromDraft = bool(a, "from-draft");
    const prepared = fromDraft ? readDraft(c.home, id) : null;
    if (fromDraft && !prepared) throw new PrError(`${id} has no PR draft (${draftPath(c.home, id)})`);
    const body = prepared ? prepared.body : flag(a, "file") ? readFileSync(flag(a, "file") as string, "utf8") : (flag(a, "body") ?? "");
    const title = prepared?.title ?? need(flag(a, "title"), '--title "what the PR does"');
    const pcx = prCtx(c);
    // A draft's links to screenshots resolve beside the draft; a --file's beside that file.
    const media = prepared ? dirname(draftPath(c.home, id)) : mediaBase(a);
    const open = (cwd: string, pushFrom?: PushFrom) =>
      createPr(pcx, c.actor, {
        ticket,
        repo,
        cwd,
        ...(pushFrom ? { pushFrom } : {}),
        title,
        body,
        draft: bool(a, "draft"),
        base: flag(a, "base"),
        mediaBase: media,
      });
    let r: ReturnType<typeof createPr>;
    try {
      // A worker pushes from its own checkout. Anyone else reads the branch in the clone and, only if it isn't pushed
      // yet, pushes from a checkout of it borrowed from the pool, so the repo's pre-push hook checks that branch's code
      // with its packages (never the clone's checkout). An already-pushed branch's PR opens with no checkout at all.
      // A run on a worker machine pushed its commit to the clone here: it goes out from this machine's pool, at that
      // commit (pushCheckout).
      const commit = process.env.RADAR_REMOTE_RUN ? process.env.RADAR_PUSH_COMMIT : undefined;
      if (own && process.env.RADAR_REMOTE_RUN && !commit)
        throw new PrError("the worker machine didn't send the commit to push: run the command again");
      r = commit
        ? open(repo.path, (fn) => withCommitCheckout(poolCtx(c), repo.name, commit, (s) => fn(s.path)))
        : own
          ? open(slotOfTicket(c.db, id)?.path ?? process.cwd())
          : open(repo.path, (fn) => withCheckout(poolCtx(c), id, (s) => fn(s.path)));
    } catch (e) {
      // Only the pool was full: the conductor opens it again from the draft once a checkout frees (retryPrOpenings).
      const retry = !own && fromDraft && e instanceof PoolFull ? { draft: bool(a, "draft") } : undefined;
      event(c.db, c.actor, "pr_create_failed", id, { why: (e as Error).message.slice(0, 4000), ...(retry ? { retry } : {}) });
      if (retry) throw new PrError(`${(e as Error).message}. Radar opens it by itself once a checkout frees: nothing to do`);
      throw e;
    }
    // Opened from the person's review: the ticket's done, and Radar follows the PR from here.
    if (fromDraft && ticket.status === "review") perform(c, "ticket", "patch", { id, input: { status: "done" } });
    return out(
      `${r.created ? "opened" : "already open:"} ${r.url}\nRadar follows it from here: checks, conflicts and review comments come back as rounds; merging is the person's.`,
    );
  },
});
