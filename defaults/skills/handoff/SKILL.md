---
name: handoff
description: How to hand work back so the next person or agent can continue without asking. Use when finishing or pausing a ticket.
---
# Handing work back

A handoff answers, in under 200 words:
1. **Done:** what changed, where (files, branch, commits), and how you know it works (tests run, output seen).
2. **Left:** what isn't done, in priority order.
3. **Surprises:** anything that contradicted the brief, an assumption you made, a rule you departed from and why.
4. **Next step:** the single thing the next person should do first.

Record it with `radar done <ticket> --handoff '…'`. Put the text in single quotes, or for a long one in a heredoc with a quoted delimiter (`--handoff "$(cat <<'EOF'` … `EOF` `)"`): in double quotes, the shell runs anything in backticks or `$(…)`. File follow-ups as tickets (`radar new "…" --discovered-from <ticket>`) instead of describing them here.
