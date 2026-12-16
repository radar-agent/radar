// Judging a way of choosing without running it (docs/plans/matching.md, "Logging every choice"): from the routing
// decisions the conductor logged (`route_chosen`, with the chance `p` its pick had) and how each ticket's work went,
// the self-normalised inverse-propensity estimate of the pass rate another policy would have had. Each logged pick
// counts by π(pick)/p, how much likelier the other policy was to make it; decisions it would never have made count
// for nothing. The effective sample size says how many decisions the estimate really rests on.

/** A logged decision with its outcome: the configurations it could choose among, the pick, its chance, and pass. */
export type Logged = {
  ticket: string;
  route: string;
  p: number | null;
  candidates: string[];
  kind: string | null;
  difficulty: number | null;
  size: number | null;
  pass: 0 | 1;
  /** The chance fit's own way of choosing gave each configuration at this decision, as its advisor logged it (in shadow
   *  or on); absent when it gave none. */
  fit?: Record<string, number>;
};
/** A policy: for a decision, the chance it gives each configuration (missing ones get 0). */
export type Policy = (d: Logged) => Record<string, number>;

export type Estimate = {
  /** Decisions with an outcome; those whose chance wasn't known (p null or 0) are left out and counted here. */
  decisions: number;
  unknown: number;
  /** The logged policy's own pass rate over the decisions used. */
  logged: number | null;
  /** The other policy's estimated pass rate, and the effective sample size behind it ((Σw)² / Σw²). */
  estimate: number | null;
  ess: number;
  /** Decisions the other policy could have made as logged (π(pick) > 0). */
  matched: number;
};

export function snips(rows: Logged[], policy: Policy): Estimate {
  let sw = 0;
  let sw2 = 0;
  let swy = 0;
  let used = 0;
  let passes = 0;
  let unknown = 0;
  let matched = 0;
  for (const d of rows) {
    if (d.p === null || !(d.p > 0)) {
      unknown++;
      continue;
    }
    used++;
    passes += d.pass;
    const w = (policy(d)[d.route] ?? 0) / d.p;
    if (w > 0) matched++;
    sw += w;
    sw2 += w * w;
    swy += w * d.pass;
  }
  return {
    decisions: used,
    unknown,
    logged: used ? passes / used : null,
    estimate: sw > 0 ? swy / sw : null,
    ess: sw2 > 0 ? (sw * sw) / sw2 : 0,
    matched,
  };
}

/** The policy that always picks `route` when it was among the candidates, else does as logged. */
export const prefer =
  (route: string): Policy =>
  (d) => ({ [d.candidates.includes(route) ? route : d.route]: 1 });

/** The policy that picks, among a decision's candidates, the one `chance` rates highest for its ticket (the first of a
 *  tie, in the order tried); as logged when it rates none. */
export const best =
  (chance: (route: string, d: Logged) => number | null): Policy =>
  (d) => {
    let top: string | null = null;
    let topP = -1;
    for (const c of d.candidates) {
      const p = chance(c, d);
      if (p !== null && p > topP) {
        top = c;
        topP = p;
      }
    }
    return { [top ?? d.route]: 1 };
  };

/** Fit's own way of choosing, as its advisor logged it at each decision; as logged where it gave no chances. */
export const asFitLogged: Policy = (d) => d.fit ?? { [d.route]: 1 };
