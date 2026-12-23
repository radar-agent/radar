### Fixed

- A migrations folder that also holds a helpers folder (`utils`), a note (`README.md`) or anything else without a number no longer marks every pull request that adds a migration as out of order. Radar compares only numbered entries, each against entries named the same way before the number, and by the number itself, so `V12` sorts after `V2`.
- The `ask-not-repeated` invariant no longer breaks each time a review is redrafted for a new commit. The new draft's ask replaces the old one, which is withdrawn in the same step.
