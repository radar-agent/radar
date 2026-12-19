### Fixed

- Radar goes back to its first configuration after a usage limit resets, whichever tool it fell back to. It waited for the fallback's tab to look still, and Grok Build's never did, so Radar stayed there for hours after a check showed the limit gone. It now waits until its last turn has ended (the agent tool's own hooks say so) with no new message for half a minute and nothing typed in its box. A wait over ten minutes is recorded with why (`lead_return_waiting`), and the `lead-returns-after-reset` invariant now catches a stop that came hours before its limit lifted.
