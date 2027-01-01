/** Which file in public/rl-policies/ each faction's RL bot plays from. */

/** One policy trained on every faction at once, taught from searched plans. */
export const RL_SHARED_POLICY_FILE = 'policy-shared-s2.json';

/** Factions the shared policy plays, chosen from the plan-taught bot's final
 *  held-out check (PHASE_REPORT.md). Cypherpunk keeps the previous shared
 *  policy as its own file, and Aliens has one taught from 30-wave plans.
 *  Mirrored in ml/desktop/rl/eval_promotion.py. */
export const RL_SHARED_POLICY_FACTIONS: ReadonlySet<string> = new Set([
  'celestial', 'harmonic', 'infernal', 'military', 'nature', 'psionic',
]);

/** Candidate files for a faction, best first. Not every faction has its own
 *  schema-2 policy; all have the legacy multimap one. */
export function rlPolicyFiles(faction: string): string[] {
  return [
    RL_SHARED_POLICY_FACTIONS.has(faction) ? RL_SHARED_POLICY_FILE : `policy-${faction}-s2.json`,
    `policy-${faction}-multimap.json`,
  ];
}
