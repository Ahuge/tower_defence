/** Which file in public/rl-policies/ each faction's RL bot plays from. */

/** One policy trained on every faction at once. */
export const RL_SHARED_POLICY_FILE = 'policy-shared-s2.json';

/** Factions where the shared policy beat the faction's own one in the final
 *  held-out check (PHASE_REPORT.md, Phase 4). Mirrored in
 *  ml/desktop/rl/eval_promotion.py. */
export const RL_SHARED_POLICY_FACTIONS: ReadonlySet<string> = new Set([
  'aliens', 'cypherpunk', 'harmonic', 'infernal', 'military', 'nature',
]);

/** Candidate files for a faction, best first. Not every faction has its own
 *  schema-2 policy; all have the legacy multimap one. */
export function rlPolicyFiles(faction: string): string[] {
  return [
    RL_SHARED_POLICY_FACTIONS.has(faction) ? RL_SHARED_POLICY_FILE : `policy-${faction}-s2.json`,
    `policy-${faction}-multimap.json`,
  ];
}
