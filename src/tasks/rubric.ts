// Kinds of work and the facets of a task's difficulty (docs/plans/matching.md): registries modules fill, so a module
// adds a kind (an images module's `visual`) or a facet without naming the module that scores work with them.
import { point } from "../lib/modules.ts";

/** What a kind's work needs of a configuration at all, whatever its ability: that it calls tools, takes these input
 *  modalities (`text`, `image`), or has a context window of at least this many tokens. */
export type WorkNeeds = { tools?: boolean; input?: string[]; context?: number };

/** A kind of work: the ability it draws on. `anchors`: work of this kind at points of the 1–100 difficulty scale, what
 *  a scorer places a task against. `alpha`: the difficulty of its work with every facet at its easiest (default 10).
 *  `needs`: what its work needs of a configuration (none when left out). */
export type WorkKind = { id: string; doc: string; anchors: [number, string][]; alpha?: number; needs?: WorkNeeds };

/** A facet of difficulty, scored 0 to 5. `inverse`: a high score makes the work easier (a check that says it's done).
 *  `usual`: what a task that wasn't scored on it counts as. */
export type DifficultyFacet = { id: string; asks: string; inverse?: boolean; usual: number };

/** Kinds of work. An id that repeats one already added is ignored. */
export const WORK_KINDS = point<WorkKind>("work-kinds");
/** Facets of difficulty. An id that repeats one already added is ignored. */
export const DIFFICULTY_FACETS = point<DifficultyFacet>("difficulty-facets");

const firsts = <T extends { id: string }>(xs: T[]): T[] => xs.filter((x, i) => xs.findIndex((y) => y.id === x.id) === i);
/** The kinds of work the loaded modules add, the first of each id. */
export const workKinds = (): WorkKind[] => firsts(WORK_KINDS.list());
/** The facets of difficulty the loaded modules add, the first of each id. */
export const difficultyFacets = (): DifficultyFacet[] => firsts(DIFFICULTY_FACETS.list());
