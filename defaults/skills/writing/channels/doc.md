# Channel: doc (memo, plan, spec, report, proposal)

A doc is read to decide or to do something. Busy readers read the top and skim the rest, so the top has to stand alone.

## Shape

- **Title**: what it is and what it's about. "Plan: moving search to Postgres", not "Search".
- **The summary first** (three to five lines): the recommendation or finding, why, what you need from the reader and by when. Someone who reads only this knows what to do.
- **Then the body, in the order the reader needs it**:
  - a plan: goal, approach, steps with owners and dates, risks and what you'll do about each, what done looks like;
  - a spec: the problem, who it's for, what it must do (checkable), what it won't do, open questions;
  - a report: what you found, how you know (sources, numbers), what it means, what you'd do;
  - a proposal: the problem, the options with their costs, the recommendation, the decision you need.
- **Headings in sentence case** that say something ("Exports fail for large accounts", not "Findings").
- **Tables** for comparisons across the same fields; prose for reasoning.
- **Numbers** with their unit, period and source. Round to what matters.
- **Open questions and assumptions** in their own short section, each with who can answer it.

## Length

As long as the decision needs and no longer. Background the reader already has goes; detail only some readers need goes in an appendix.

## How it goes out

Output Markdown. The person or the lead decides where it lives (a file, a page, a shared doc); Radar's renderer (`radar render`) can make it a styled page.
