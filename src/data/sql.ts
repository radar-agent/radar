// SQL fragments more than one adapter or query builds on. Only src/data/ uses them.

/** SQL for the connection an agent exit counts against, also mapping the short forms `claude`, `pi:openrouter` and none. */
export const ACCOUNT_SQL = `CASE COALESCE(json_extract(payload, '$.account'), 'claude')
  WHEN 'claude' THEN 'claude/subscription' WHEN 'pi' THEN 'pi/default'
  ELSE REPLACE(json_extract(payload, '$.account'), ':', '/') END`;
/** The same, for a workers row's account column. */
export const WORKER_ACCOUNT_SQL = `CASE COALESCE(w.account, 'claude') WHEN 'claude' THEN 'claude/subscription' WHEN 'pi' THEN 'pi/default' ELSE REPLACE(w.account, ':', '/') END`;

/** A ticket that's still open (neither done nor cancelled), for a WHERE on the tickets table (alias it with `t.${OPEN}`). */
export const OPEN = "status NOT IN ('done','cancelled')";
