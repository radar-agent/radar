import assert from "node:assert/strict";
import type { Incident } from "../sim.ts";

const thread = (id: string, line: number, comments: [string, string][]) => ({
  id,
  path: "deploy/catalogue.yaml",
  line,
  isResolved: false,
  isOutdated: false,
  comments: comments.map(([cid, body]) => ({ id: cid, author: "coderabbitai[bot]", body, url: "", at: "" })),
});

export default {
  id: "nearby-threads",
  incident:
    "2026-11-27 19:21: #107's two CodeRabbit threads, on lines 88 and 97 of one file, shared a 20-line-band fingerprint, so each counted as the other coming back, and the PR stepped back.",
  start: { start: "2026-11-28T03:00:00Z" },
  async run(sim) {
    sim.pr(107, { threads: [thread("T88", 88, [["c1", "Pin the image tag"]]), thread("T97", 97, [["c2", "Quote this value"]])] });
    sim.sync();
    const t = sim.prTicket(107) as string;
    sim.work(t); // a round runs; the worker pushes a fix but both threads are still open
    sim.advance("10m");
    sim.pr(107, {
      headSha: "bbb222",
      updatedAt: "2026-11-28T03:10:00Z",
      threads: [thread("T88", 88, [["c1", "Pin the image tag"]]), thread("T97", 97, [["c2", "Quote this value"]])],
    });
    sim.sync();
    assert.equal(sim.stepBacks().length, 0, "two threads nine lines apart are two findings, neither came back");
    // The reviewer answers on T88 after a second round: that one did come back.
    sim.work(t);
    sim.advance("10m");
    sim.pr(107, {
      headSha: "ccc333",
      updatedAt: "2026-11-28T03:20:00Z",
      threads: [
        thread("T88", 88, [
          ["c1", "Pin the image tag"],
          ["c3", "Still floating: pin the digest"],
        ]),
        thread("T97", 97, [["c2", "Quote this value"]]),
      ],
    });
    sim.sync();
    assert.equal(sim.stepBacks().length, 1);
    assert.match(sim.stepBacks()[0]?.brief ?? "", /thread:T88/);
  },
} satisfies Incident;
