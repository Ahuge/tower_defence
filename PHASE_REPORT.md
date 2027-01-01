
## Opening search: which lost cells are winnable

`opening_search.mts` searched simple build plans on the 26 faction+map cells the
shipped bots lose (hard, 20 waves; about 2,000-6,300 games per search). The best
plan was picked on search seeds, then scored on 24 other training-range seeds.
Cells show average wave (wins of 24). "Zone" uses the bots' own placement;
"free" places at chosen points along the path.

| Map | Faction | Shipped bot | Zone plan | Free plan |
|---|---|---|---|---|
| crossroads | aliens | 12.9 (0) | 20.0 (21) | 11.9 (0) |
| crossroads | mechanical | 20.0 (0) | 19.3 (0) | 20.0 (0) |
| crossroads | military | 8.4 (0) | 13.9 (0) | 9.4 (0) |
| crossroads | nature | 8.2 (0) | 18.8 (7) | 9.6 (0) |
| fortress | aliens | 14.7 (1) | 19.6 (10) | 18.1 (5) |
| fortress | harmonic | 3.0 (0) | 20.0 (24) | 9.4 (0) |
| fortress | mechanical | 10.4 (0) | 10.4 (0) | 12.1 (0) |
| fortress | military | 7.8 (0) | 17.0 (14) | 14.7 (0) |
| fortress | nature | 3.0 (0) | 19.2 (12) | 9.2 (0) |
| gauntlet | aliens | 6.1 (0) | 10.0 (0) | 10.0 (0) |
| gauntlet | arcane | 8.1 (0) | 9.2 (0) | 18.8 (6) |
| gauntlet | celestial | 8.0 (0) | 10.0 (0) | 18.0 (6) |
| gauntlet | cypherpunk | 8.5 (0) | 13.5 (1) | 20.0 (24) |
| gauntlet | harmonic | 3.0 (0) | 8.3 (0) | 10.0 (0) |
| gauntlet | infernal | 10.0 (0) | 12.7 (0) | 19.6 (13) |
| gauntlet | mechanical | 3.0 (0) | 7.3 (0) | 9.7 (0) |
| gauntlet | military | 7.5 (0) | 8.8 (0) | 8.0 (0) |
| gauntlet | nature | 3.0 (0) | 8.5 (0) | 7.8 (0) |
| gauntlet | psionic | 3.0 (0) | 9.3 (0) | 13.8 (2) |
| islands | military | 8.2 (0) | 19.6 (23) | 18.4 (5) |
| plains | military | 9.0 (0) | 19.2 (21) | 20.0 (24) |
| siege | military | 8.9 (0) | 18.2 (11) | 19.8 (23) |
| spiral | aliens | 9.5 (0) | 20.0 (24) | 20.0 (24) |
| spiral | celestial | 17.9 (0) | 20.0 (24) | 20.0 (24) |
| spiral | harmonic | 7.8 (0) | 20.0 (24) | 11.2 (2) |
| spiral | nature | 8.2 (0) | 20.0 (24) | 19.2 (14) |

- 13 cells are won with the bots' own placement (7 to 24 wins), so those losses
  come from learned play, not from tower balance.
- 5 Gauntlet cells (Arcane, Celestial, Cypherpunk, Infernal, Psionic) are won
  only, or almost only, with free placement: the 12-zone action space limits them.
- 8 cells were not won: Gauntlet for Aliens, Harmonic, Mechanical, Military and
  Nature; Crossroads for Mechanical and Military; Fortress for Mechanical. That
  is a limit of this search, not proof they can't be won.
- The Nature Crossroads and Fortress plans are mostly Vipers, and the Aliens
  plans mostly mass Spitters and Swarmlings. Mobile units deal no damage on the
  current VS CPU board, so Swarmling plans would not carry over live.

## Live rules: one engine for training and VS CPU (2026-12-25)

The CPU's live board now runs on the engine we train on. While merging them we
found that `HeadlessMatch` skipped the live game's wave-start/wave-end tower
rules (expiry, decay, Swarmling spawns, life on kill, mobile units returning
home). Shipped bots, 8 maps x 24 paired games, hard, 20 waves, wins of 192:

| Faction | Old headless rules | Live rules |
|---|---|---|
| Infernal | 165 | **86** (p < 0.001) |
| Celestial | 144 | 168 (p < 0.001) |
| Aliens | 89 | 97 (p = 0.008) |
| Psionic | 141 | 138 (p = 0.45) |
| Arcane, Cypherpunk, Harmonic, Mechanical, Military, Nature, Void | same | same |

The refactor alone matched the old engine in 176 of 176 games. Consequences:

- Earlier Infernal scores, including its promotion check, overstate the bot. It
  needs retraining under live rules.
- The opening-search plans were found under the old rules and must be replayed
  before use as teachers, above all for Infernal, Celestial and Aliens.
- Frame cost of the CPU's board at 6x CPU slowdown and 4x game speed (Nature,
  wave 18, 40 towers): about 1 ms median, 2.5 ms p99.

## Bots taught by searched plans, under live rules (2026-12-29)

**Plans.** All 13 plans found under the old rules still win under live rules and
the exact action masks (12-24 of 24 fresh games). New ones: Military Crossroads
18, Infernal Spiral 24, Serpentine 24, Crossroads 22, Psionic Siege 23, Spiral
18. Still none for Mechanical Crossroads/Fortress and Infernal Fortress; the
Gauntlet was left out. A first replay for Celestial and Psionic scored their
legacy bots instead of the plans (legacy policies ignored the plan); RLBrain now
refuses that, and `plans_30_waves_first_pass.txt` is wrong for those two.

**Training.** From p3b/it120: plan games (40% of each batch, balanced by map)
mixed with p3b's own play elsewhere, then four DAgger rounds (student plays, plan
labels) -> live4. Then 80 PPO rounds (p4) with extra games on 21 hard pairs and a
0.3x KL anchor there and for Infernal. Picked it80 at T 0.7 on dev seeds
4940001+ (`dev_selection.txt`), committed before the final check.

**Final check** (seeds 1410067+, now consumed; 160 sampled games per faction and
setting; `promotion.txt`, `games.csv`). Wins over 11 factions, shipped -> new:
20 waves 1151 -> 1364, 30 waves 553 -> 675, Random maps 320 -> 428, endless 137
-> 122, endless Random 35 -> 47 (of 1760 each).

| Verdict | Factions |
|---|---|
| SHIP | Nature, Military, Aliens, Infernal, Psionic |
| ASK | Void, Celestial, Harmonic |
| KEEP | Arcane, Mechanical, Cypherpunk |

- Aliens passes on totals but slips on maps it always won: Islands 20 -> 17,
  Plains 20 -> 17, Siege 20 -> 16 (of 20).
- Void: standard-30 wins 133 -> 118 and endless 87 -> 51; Random 37 -> 62.
- Harmonic: 20-wave wins 100 -> 122; endless Random -2.2 waves.
- Celestial: 20-wave wins level at 140 (-0.09 waves); Random 68 -> 113.
- Nature's Crossroads and Fortress plans lean on Vipers, which people do not
  build, so its gain says nothing about balance.
- One training seed. The plan and PPO steps were not ablated beyond the dev table.

**Installed** as `policy-shared-s2.json` for Aliens, Celestial, Harmonic,
Infernal, Military, Nature and Psionic. Cypherpunk keeps the old shared policy
as `policy-cypherpunk-s2.json`; Void, Arcane and Mechanical are unchanged.

**Engine fix found while installing.** `HeadlessMatch` asked the brain for a
mid-wave move even on the tick that ended the wave, then dropped the build move
it got back; live play does not. The final check above ran with that bug in both
arms. Replaying the new bot's dev games (880 per setting, paired) after the fix:
20 waves 680 -> 686 wins, 30 waves 339 -> 341 (+0.11 waves, 95% CI 0.02 to 0.21),
Random 199 -> 197. The shipped bots were not replayed.

## Aliens at 30 waves (2026-12-30)

**Plans.** Searching at 30 waves (four phases instead of three, four restarts
per map) found Aliens plans that win 19-24 of 24 fresh 30-wave games on six maps,
and 24 of 24 at 20 waves on all seven. Fortress reaches wave 27.8 but wins none
at 30. Gauntlet was not searched.

**Training.** Aliens only, from the installed shared bot: plan games plus four
DAgger rounds -> al4. A further 80 PPO rounds weighted to Random maps did not
help enough: its best checkpoint won 219 of 480 dev games against al4's 242.

**Final check** (seeds 1520071+, now consumed; 160 sampled games per setting):

| Setting | Installed: wins (avg wave) | al4: wins (avg wave) | Wave change [95% CI] |
|---|---|---|---|
| 20 waves | 104 (17.7) | 134 (18.2) | +0.47 [0.21, 0.81] |
| 30 waves | 1 (21.0) | 98 (26.1) | +5.10 [4.46, 5.75] |
| Random, 30 waves | 0 (15.1) | 3 (15.8) | +0.66 [0.04, 1.27] |
| Endless | 0 (19.0) | 0 (20.2) | +1.19 [0.44, 1.93] |
| Endless, Random | 0 (15.2) | 0 (15.3) | +0.15 [-0.17, 0.46] |

Verdict SHIP. Installed 2026-12-31 as `policy-aliens-s2.json`. Random maps stay weak: the plans are per map.
One training seed. Files: `ml/desktop/rl/experiments/generalization/aliens_30_waves/`.
