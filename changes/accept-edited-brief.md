### Fixed

- `radar proposal accept` on a ticket whose brief was edited after the worker handed back starts it again on that brief, as `--brief` does. Editing the brief and then accepting closed the ticket as done instead. Accepting with no revised brief still closes it, and the inbox's **done** still closes it.
