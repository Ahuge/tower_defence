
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
