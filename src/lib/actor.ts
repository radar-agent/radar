// Who an actor is, from the name the event log records.

/** The person themselves: in a terminal (`human:<you>`) or the web UI (`human:<you> via ui`). Not an agent, and not the
 *  lead's attended session (`human:<you> via lead`): what only the person may do, an agent never does for them. */
export const isPerson = (actor: string) => actor.startsWith("human:") && (!actor.includes(" via ") || actor.endsWith(" via ui"));
