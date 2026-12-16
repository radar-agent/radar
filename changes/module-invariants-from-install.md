### Fixed

- A module's invariants hold from when the module came into your Radar, so an update that adds one no longer reports work started before it as broken. After the update that added task matching, `route-logged` flagged runs the previous build had started, before anything recorded routing decisions.
