"""RL environment interface for the tower_defence game.

Faction-parameterized (see FACTION_TOWERS): the policy shape is
mostly shared — the classic 17-dim state / 86 actions (7 towers x 12
zones + save + upgrade) for factions with <= 7 towers, with trailing
build slots padded/masked for smaller rosters. Factions with 8 towers
use 8 build slots instead (18-dim base state / 98 actions), so they
get their own per-faction action_dim/state_dim contract.

The game itself runs in TypeScript — Python NEVER steps the game directly.
This module documents the shared state/action/reward contract and provides
the episode-granularity "env" operations: run the TypeScript episode runner
as a subprocess, parse the trajectory JSONL it produces, and compute GAE
advantages from recorded rewards/values.

Known limitation (by design): there is no tick-by-tick ``env.step()`` from
Python. The game loop lives in TypeScript and can only be driven at episode
granularity through ``run_episode.mts``. A persistent-process stepping
interface (e.g. a socket/stdio bridge the TS side polls each tick) is future
work if per-step control from Python is ever needed; for PPO, episode
granularity is sufficient because the runner records every step.
"""

import json
import os
import subprocess
import sys
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import numpy as np

STATE_DIM = 17
# v3: spatial aggregates appended by BoardEncoder (TS). Keep the
# order in sync with SPATIAL_FEATURE_NAMES there.
SPATIAL_FEATURE_NAMES = [
    'path_cover_pct',
    'maze_gain_norm',
    'best_cell_cover',
    'mean_tower_dist',
    'exit_covered',
]
STATE_DIM_V3 = STATE_DIM + len(SPATIAL_FEATURE_NAMES)

# v4: per-zone tower density & coverage features appended by BoardEncoder.
ZONE_SPATIAL_FEATURE_NAMES = (
    [f'zone_towers_z{z}' for z in range(12)]
    + [f'zone_cover_z{z}' for z in range(12)]
)
STATE_DIM_V4 = STATE_DIM_V3 + len(ZONE_SPATIAL_FEATURE_NAMES)  # 46

# v5: per-zone mazing potential features (max ΔL path extension per zone).
ZONE_MAZE_FEATURE_NAMES = [f'zone_maze_gain_z{z}' for z in range(12)]
STATE_DIM_V5 = STATE_DIM_V4 + len(ZONE_MAZE_FEATURE_NAMES)  # 58

# v6: per-zone post-placement Total Army Exposure gain features (max ΔE per zone).
ZONE_EXPOSURE_FEATURE_NAMES = [f'zone_exposure_gain_z{z}' for z in range(12)]
STATE_DIM_V6 = STATE_DIM_V5 + len(ZONE_EXPOSURE_FEATURE_NAMES)  # 70

# v7: per-zone map topology features (exit proximity + multi-lane path traffic).
ZONE_TOPOLOGY_FEATURE_NAMES = (
    [f'zone_exit_prox_z{z}' for z in range(12)]
    + [f'zone_path_traffic_z{z}' for z in range(12)]
)
STATE_DIM_V7 = STATE_DIM_V6 + len(ZONE_TOPOLOGY_FEATURE_NAMES)  # 94

# v8: global aura-network aggregates + per-zone aura coverage / short-range
# coverage features (BoardEncoder TS). Feature order matches BoardEncoder:
#   AURA_FEATURE_NAMES (4) then zone_aura_cover_z0..11 then zone_short_cover_z0..11.
AURA_FEATURE_NAMES = (
    'aura_pairs_norm', 'buffed_dps_frac', 'aura_towers_norm', 'damage_towers_norm',
)
ZONE_SYNERGY_FEATURE_NAMES = (
    [f'zone_aura_cover_z{z}' for z in range(12)]
    + [f'zone_short_cover_z{z}' for z in range(12)]
)
STATE_DIM_V8 = STATE_DIM_V7 + len(AURA_FEATURE_NAMES) + len(ZONE_SYNERGY_FEATURE_NAMES)  # 122

# Standard 8 playable maps supported by run_episode.mts --map all.
STANDARD_MAPS = [
    'plains', 'crossroads', 'fortress', 'serpentine',
    'islands', 'gauntlet', 'spiral', 'siege',
]

# Max build actions per faction (slots 0-6). Factions with fewer towers
# pad the remaining slots — those actions are permanently masked out,
# so every faction shares one 17-dim state / 86-action policy shape.
MAX_BUILD_ACTIONS = 7

# Placement zones: the 36x26 board is split into 6 columns x 2 rows.
# Build action = tower_idx * ZONE_DIM + zone, where
# zone = row_bucket * ZONE_COLS + col_bucket. The RL policy picks the
# zone; the imitation scorer picks the exact cell inside it.
GRID_COLS = 36
GRID_ROWS = 26
ZONE_COLS = 6
ZONE_ROWS = 2
ZONE_DIM = ZONE_COLS * ZONE_ROWS  # 12
ACTION_SAVE = MAX_BUILD_ACTIONS * ZONE_DIM  # 84
ACTION_UPGRADE = ACTION_SAVE + 1  # 85
ACTION_DIM = ACTION_UPGRADE + 1  # 86

# Legacy 9-action space (v1 policies): 0-6 build, 7 save, 8 upgrade.
ACTION_DIM_V1 = 9
ACTION_SAVE_V1 = 7
ACTION_UPGRADE_V1 = 8

# Policy file schemas. Missing metadata in old JSON means LEGACY.
POLICY_SCHEMA_LEGACY = 1
POLICY_SCHEMA_STRUCTURED_V2 = 2

# Structured-v2 factorized action contract. Keep in sync with
# src/systems/bots/learning/RLActionContract.ts.
ACTION_KINDS = (
    'build', 'upgrade', 'sell', 'send', 'frontierBuy', 'frontierManage', 'wait',
)
MAX_BUILD_SLOTS = 8
MAX_TOWER_TARGETS = 32
MAX_BRANCH_CHOICES = 4
SEND_SLOTS = 8
FRONTIER_BUY_SLOTS = 2
MAX_OWNED_FRONTIER = 8
MANAGE_ACTIONS = ('overcharge', 'dig', 'harvest')
STRUCTURED_MASK_NAMES = (
    'kind', 'buildTower', 'buildZone', 'upgradeTarget', 'branch',
    'sellTarget', 'send', 'frontierBuy', 'manageTarget', 'manageAction',
)
STRUCTURED_HEAD_DIM = (
    len(ACTION_KINDS)
    + MAX_BUILD_SLOTS + ZONE_DIM
    + MAX_TOWER_TARGETS + MAX_BRANCH_CHOICES
    + MAX_TOWER_TARGETS
    + SEND_SLOTS + FRONTIER_BUY_SLOTS
    + MAX_OWNED_FRONTIER + len(MANAGE_ACTIONS)
)

# Schema-2 factorized heads, in canonical order (RL_HEAD_NAMES in
# RLActionContract.ts). Recorded trajectories carry one index per head
# ("heads", -1 = unused) and the per-head masks concatenated in this order
# ("mask"; branch/manageAction are conditioned on the chosen target).
STRUCTURED_HEAD_NAMES = STRUCTURED_MASK_NAMES
STRUCTURED_ACTION_HEADS = {
    'kind': len(ACTION_KINDS),
    'buildTower': MAX_BUILD_SLOTS,
    'buildZone': ZONE_DIM,
    'upgradeTarget': MAX_TOWER_TARGETS,
    'branch': MAX_BRANCH_CHOICES,
    'sellTarget': MAX_TOWER_TARGETS,
    'send': SEND_SLOTS,
    'frontierBuy': FRONTIER_BUY_SLOTS,
    'manageTarget': MAX_OWNED_FRONTIER,
    'manageAction': len(MANAGE_ACTIONS),
}
# Child heads see a one-hot of the parent's chosen index (RL_HEAD_PARENTS).
STRUCTURED_HEAD_PARENTS = {
    'buildZone': 'buildTower',
    'branch': 'upgradeTarget',
    'manageAction': 'manageTarget',
}
# Argument heads sampled for each kind, in order (RL_KIND_HEADS).
STRUCTURED_KIND_HEADS = {
    'build': ('buildTower', 'buildZone'),
    'upgrade': ('upgradeTarget', 'branch'),
    'sell': ('sellTarget',),
    'send': ('send',),
    'frontierBuy': ('frontierBuy',),
    'frontierManage': ('manageTarget', 'manageAction'),
    'wait': (),
}

# Schema-2 state (RL_STRUCTURED_STATE_DIM in RLBrain.ts): the v8 state at
# 8 build slots, then 8 build-slot, 32 tower-slot, 8 frontier-slot blocks
# and 6 Versus features. Python treats it as an opaque vector; only the
# dimension must match.
STRUCTURED_BUILD_SLOTS = MAX_BUILD_SLOTS
STRUCTURED_BUILD_SLOT_DIM = 3
STRUCTURED_TOWER_SLOT_DIM = 7
FRONTIER_MECHANICS = ('steady', 'overcharge', 'dig', 'grow', 'gamble')
STRUCTURED_FRONTIER_SLOT_DIM = 1 + len(FRONTIER_MECHANICS) + 2
STRUCTURED_VERSUS_DIM = 6
STRUCTURED_STATE_DIM = (
    STATE_DIM_V8 + (STRUCTURED_BUILD_SLOTS - MAX_BUILD_ACTIONS)
    + STRUCTURED_BUILD_SLOTS * STRUCTURED_BUILD_SLOT_DIM
    + MAX_TOWER_TARGETS * STRUCTURED_TOWER_SLOT_DIM
    + MAX_OWNED_FRONTIER * STRUCTURED_FRONTIER_SLOT_DIM
    + STRUCTURED_VERSUS_DIM
)  # 441
# Structured state v2 (RL_STRUCTURED_STATE_DIM_V2): v1 plus a per-tower
# value block (cells in range, damage per creep, upgrade gain, gain per
# gold) for each of the MAX_TOWER_TARGETS slots, appended at the end.
STRUCTURED_TOWER_VALUE_DIM = 4
STRUCTURED_STATE_DIM_V2 = STRUCTURED_STATE_DIM + MAX_TOWER_TARGETS * STRUCTURED_TOWER_VALUE_DIM  # 569
# Structured state v3 (RL_STRUCTURED_STATE_DIM_V3): v2 plus a wave-horizon
# block (wave/40; next two waves' log total HP, flying, boss, count).
STRUCTURED_WAVE_DIM = 9
STRUCTURED_STATE_DIM_V3 = STRUCTURED_STATE_DIM_V2 + STRUCTURED_WAVE_DIM  # 578
# Structured state v4: v3 plus wave/mode/map context:
#   log1p(wave)/6, endless 0/1, waveCap/100, modeKnown 0/1,
#   map one-hot x MAP_IDS (crossroads, fortress, gauntlet, islands, plains,
#   serpentine, siege, spiral, random).
STRUCTURED_MAP_IDS = (
    'crossroads', 'fortress', 'gauntlet', 'islands', 'plains',
    'serpentine', 'siege', 'spiral', 'random',
)
STRUCTURED_V4_DIM = 4 + len(STRUCTURED_MAP_IDS)  # 13
STRUCTURED_STATE_DIM_V4 = STRUCTURED_STATE_DIM_V3 + STRUCTURED_V4_DIM  # 591
# Structured state v5: v4 plus firewall beam state (Cypherpunk):
#   linkedPairs/8, unpairedFirewalls/8, beamCoverageTiles/20,
#   log1p(beamCoverageTiles * firewallDps)/10.
STRUCTURED_FIREWALL_DIM = 4
STRUCTURED_STATE_DIM_V5 = STRUCTURED_STATE_DIM_V4 + STRUCTURED_FIREWALL_DIM  # 595
# Structured state v6: v5 plus tower-definition block for the 8 build
# slots (8 x 16) and exact tower positions for the 32 tower slots
# (32 x 2). Used by the entity/pointer architecture.
STRUCTURED_TOWER_DEF_DIM = 16
STRUCTURED_TOWER_POS_DIM = 2
STRUCTURED_STATE_DIM_V6 = (
    STRUCTURED_STATE_DIM_V5
    + MAX_BUILD_SLOTS * STRUCTURED_TOWER_DEF_DIM
    + MAX_TOWER_TARGETS * STRUCTURED_TOWER_POS_DIM
)  # 787
# Structured state v7: v6 plus macro/zone/wave-composition features for
# flat endless/standard training (81 dims; see RLBrain.ts for order):
#   6 macro + 12 zone candidate/on-path/levels/dps x4 (48) + 3 waves x9.
STRUCTURED_V7_DIM = 81
STRUCTURED_STATE_DIM_V7 = STRUCTURED_STATE_DIM_V6 + STRUCTURED_V7_DIM  # 868
# Structured state v8: v7 plus global readiness/economy (12) and per-zone
# role mix (12 zones x 4 roles = 48) -> 60 dims (state v8 = 928).
STRUCTURED_V8_DIM = 60
STRUCTURED_STATE_DIM_V8 = STRUCTURED_STATE_DIM_V7 + STRUCTURED_V8_DIM  # 928
# Structured state v9: explicit semantic entity token pack used by
# EntitySetActorCritic (RLBrain.ts extractStructuredStateV9, 1907 dims).
# Layout: global 75 (34 core + 8 topology + 3 upcoming waves x9 + 6 versus)
# + 8 build tokens x32 (4 slot + 28-dim towerDefinitionFeaturesV2)
# + 32 tower tokens x40 (12 slot/value/pos + 28-dim def v2)
# + 12 zone tokens x18 + 8 frontier tokens x10.
STRUCTURED_TOWER_DEF_V2_DIM = 28
STRUCTURED_V9_GLOBAL_CORE_DIM = 34
STRUCTURED_V9_TOPOLOGY_DIM = 8
STRUCTURED_V9_WAVES = 3
STRUCTURED_V9_WAVE_DETAIL_DIM = 9
STRUCTURED_V9_VERSUS_DIM = 6
STRUCTURED_V9_GLOBAL_DIM = (
    STRUCTURED_V9_GLOBAL_CORE_DIM + STRUCTURED_V9_TOPOLOGY_DIM
    + STRUCTURED_V9_WAVES * STRUCTURED_V9_WAVE_DETAIL_DIM
    + STRUCTURED_V9_VERSUS_DIM
)  # 75
STRUCTURED_V9_BUILD_SLOTS = MAX_BUILD_SLOTS
STRUCTURED_V9_BUILD_TOKEN_DIM = 4 + STRUCTURED_TOWER_DEF_V2_DIM  # 32
STRUCTURED_V9_TOWER_SLOTS = MAX_TOWER_TARGETS
STRUCTURED_V9_TOWER_TOKEN_DIM = 12 + STRUCTURED_TOWER_DEF_V2_DIM  # 40
STRUCTURED_V9_ZONE_SLOTS = ZONE_DIM
STRUCTURED_V9_ZONE_TOKEN_DIM = 18
STRUCTURED_V9_FRONTIER_SLOTS = MAX_OWNED_FRONTIER
STRUCTURED_V9_FRONTIER_TOKEN_DIM = 10
STRUCTURED_V9_GLOBAL_START = 0
STRUCTURED_V9_BUILD_START = STRUCTURED_V9_GLOBAL_START + STRUCTURED_V9_GLOBAL_DIM  # 75
STRUCTURED_V9_TOWER_START = (
    STRUCTURED_V9_BUILD_START
    + STRUCTURED_V9_BUILD_SLOTS * STRUCTURED_V9_BUILD_TOKEN_DIM
)  # 331
STRUCTURED_V9_ZONE_START = (
    STRUCTURED_V9_TOWER_START
    + STRUCTURED_V9_TOWER_SLOTS * STRUCTURED_V9_TOWER_TOKEN_DIM
)  # 1611
STRUCTURED_V9_FRONTIER_START = (
    STRUCTURED_V9_ZONE_START
    + STRUCTURED_V9_ZONE_SLOTS * STRUCTURED_V9_ZONE_TOKEN_DIM
)  # 1827
STRUCTURED_STATE_DIM_V9 = (
    STRUCTURED_V9_FRONTIER_START
    + STRUCTURED_V9_FRONTIER_SLOTS * STRUCTURED_V9_FRONTIER_TOKEN_DIM
)  # 1907
# grid4 cell-placement feature bank: 4 shortlisted cells x 9 geometric
# features (state vector stays v6; features travel per build step).
STRUCTURED_PLACEMENT_CELL_FEATURES = 9
STRUCTURED_PLACEMENT_CELL_SLOTS = 4

# Buildable towers per faction, in action order (cost order). The RL
# policy is faction-agnostic: for tower i, actions
# i*ZONE_DIM .. i*ZONE_DIM+ZONE_DIM-1 build FACTION_TOWERS[f][i] in
# each zone; the save action skips, the upgrade action upgrades the
# cheapest tower. Factions with fewer than 7 towers leave the trailing
# build slots empty (always masked); factions with 8 towers use 8 slots
# (action_dim 98, state base 18) — see build_slots/action_dim below.
FACTION_TOWERS = {
    'arcane': [
        'arcane_bolt', 'arcane_frost', 'arcane_storm', 'arcane_focus',
        'arcane_drain', 'arcane_meteor', 'arcane_nova',
    ],
    'mechanical': [
        'mech_wall', 'mech_turret', 'mech_flamethrower', 'mech_tesla',
        'mech_mortar', 'mech_shredder', 'mech_railgun', 'mech_titan',
    ],
    'nature': [
        'nature_bramble', 'nature_root', 'nature_viper', 'nature_blossom',
        'nature_spore', 'nature_sunroot', 'nature_vine', 'nature_elder',
    ],
    'void': [
        'void_gambler', 'void_spike', 'void_siphon', 'void_rift',
        'void_oblivion',
    ],
    'military': [
        'mil_sandbag', 'mil_wire', 'mil_rifleman', 'mil_sniper',
        'mil_heavy', 'mil_artillery', 'mil_commander',
    ],
    'aliens': [
        'alien_spitter', 'alien_stinger', 'alien_swarm_node', 'alien_acid',
        'alien_hive_spire', 'alien_brood_mother', 'alien_swarmling',
        'alien_overmind',
    ],
    'cypherpunk': [
        'cyber_ping', 'cyber_firewall', 'cyber_virus', 'cyber_backdoor',
        'cyber_ddos', 'cyber_rootkit', 'cyber_zeroday',
    ],
    'infernal': [
        'infernal_imp', 'infernal_hellfire', 'infernal_soul_drain',
        'infernal_bomber', 'infernal_immolate', 'infernal_apocalypse',
    ],
    'celestial': [
        'celestial_acolyte', 'celestial_ward', 'celestial_smite',
        'celestial_martyr', 'celestial_prophet', 'celestial_absolution',
    ],
    'psionic': [
        'psi_probe', 'psi_mesmer', 'psi_terror', 'psi_mind_spike',
        'psi_overmind',
    ],
    'harmonic': [
        'harmonic_resonator', 'harmonic_amplifier', 'harmonic_quickener',
        'harmonic_reach', 'harmonic_critical_mass', 'harmonic_conduit',
        'harmonic_crescendo',
    ],
}

# Factions the RL pipeline can train (chaos/random have no fixed roster).
RL_FACTIONS = tuple(FACTION_TOWERS)


def build_slots(faction):
    """Number of build-action slots for a faction (>= MAX_BUILD_ACTIONS)."""
    return max(MAX_BUILD_ACTIONS, len(build_towers(faction)))


def action_save(faction):
    """Action id of the save/skip action for a faction."""
    return build_slots(faction) * ZONE_DIM


def action_upgrade(faction):
    """Action id of the upgrade-cheapest action for a faction."""
    return action_save(faction) + 1


def action_dim(faction):
    """Action-space size for a faction (86 for 7 slots, 98 for 8)."""
    return action_upgrade(faction) + 1


def state_dim(faction, version=2):
    """State-vector size for a faction and feature version.

    The base state is 4 fixed features + one count per build slot +
    6 next-wave/board features, so an 8-slot faction has one extra
    base dimension versus the classic 17-dim state.

    version 7 appends the per-zone map-topology features (24 dims) and
    version 8 appends the global aura-network features + per-zone aura
    coverage / short-range coverage features (28 dims).
    """
    if version >= 9:
        return STRUCTURED_STATE_DIM_V9
    base = 10 + build_slots(faction)  # 17 for 7 slots, 18 for 8
    extra = (len(SPATIAL_FEATURE_NAMES) if version >= 3 else 0)
    extra += (len(ZONE_SPATIAL_FEATURE_NAMES) if version >= 4 else 0)
    extra += (len(ZONE_MAZE_FEATURE_NAMES) if version >= 5 else 0)
    extra += (len(ZONE_EXPOSURE_FEATURE_NAMES) if version >= 6 else 0)
    extra += (len(ZONE_TOPOLOGY_FEATURE_NAMES) if version >= 7 else 0)
    extra += (len(AURA_FEATURE_NAMES) if version >= 8 else 0)
    extra += (len(ZONE_SYNERGY_FEATURE_NAMES) if version >= 8 else 0)
    return base + extra


def zone_of_cell(col, row):
    """Zone index of a board cell: row_bucket * ZONE_COLS + col_bucket."""
    col_width = GRID_COLS / ZONE_COLS
    row_height = GRID_ROWS / ZONE_ROWS
    col_bucket = min(ZONE_COLS - 1, max(0, int(col // col_width)))
    row_bucket = min(ZONE_ROWS - 1, max(0, int(row // row_height)))
    return row_bucket * ZONE_COLS + col_bucket


def build_towers(faction):
    """Build-action tower ids for a faction, in action order."""
    if faction not in FACTION_TOWERS:
        raise ValueError(
            f'no RL tower table for faction {faction!r} '
            f'(known: {sorted(FACTION_TOWERS)})')
    return FACTION_TOWERS[faction]


def _v9_state_names():
    """Canonical 1907-dim names for structured state v9 (semantic tokens).
    Layout must match RLBrain.ts extractStructuredStateV9 and the
    STRUCTURED_V9_* offsets above."""
    names = (
        [f'v9_global_core_{i}' for i in range(STRUCTURED_V9_GLOBAL_CORE_DIM)]
        + [f'v9_topology_{i}' for i in range(STRUCTURED_V9_TOPOLOGY_DIM)]
        + [
            f'v9_wave{k}_{j}'
            for k in range(STRUCTURED_V9_WAVES)
            for j in range(STRUCTURED_V9_WAVE_DETAIL_DIM)
        ]
        + [f'v9_versus_{i}' for i in range(STRUCTURED_V9_VERSUS_DIM)]
    )
    names += [
        f'v9_build{i}_{j}'
        for i in range(STRUCTURED_V9_BUILD_SLOTS)
        for j in range(STRUCTURED_V9_BUILD_TOKEN_DIM)
    ]
    names += [
        f'v9_tower{i}_{j}'
        for i in range(STRUCTURED_V9_TOWER_SLOTS)
        for j in range(STRUCTURED_V9_TOWER_TOKEN_DIM)
    ]
    names += [
        f'v9_zone{i}_{j}'
        for i in range(STRUCTURED_V9_ZONE_SLOTS)
        for j in range(STRUCTURED_V9_ZONE_TOKEN_DIM)
    ]
    names += [
        f'v9_frontier{i}_{j}'
        for i in range(STRUCTURED_V9_FRONTIER_SLOTS)
        for j in range(STRUCTURED_V9_FRONTIER_TOKEN_DIM)
    ]
    assert len(names) == STRUCTURED_STATE_DIM_V9
    return names


def state_names(faction, version=2):
    """Canonical state feature names for a faction.

    Slots 4..(4+slots-1) are per-tower counts in FACTION_TOWERS order;
    trailing slots beyond the faction's roster are unused (always 0).
    8-tower factions therefore have one extra base feature (18 vs 17).

    version=2 (default) is the classic 17-dim state; 3 appends spatial
    aggregates, 4 per-zone spatial, 5 per-zone mazing potential, 6
    per-zone Total Army Exposure gain, 7 per-zone topology, and 8 the
    aura-synergy / short-range coverage features.
    """
    if version >= 9:
        return _v9_state_names()
    towers = build_towers(faction)
    slots = build_slots(faction)
    names = [
        'wave',                 # 0: wave / 20
        'gold',                 # 1: gold / 1000
        'lives',                # 2: lives / 100
        'tower_count',          # 3: tower_count / 100
    ]
    for i in range(slots):
        if i < len(towers):
            names.append(f'count_{towers[i]}')  # 4..4+slots-1: / 20
        else:
            names.append(f'count_unused_{i}')   # always 0
    names += [
        'next_wave_creeps',     # next wave total creep count / 50
        'next_wave_armored',    # 0/1
        'next_wave_flying',     # 0/1
        'next_wave_shielded',   # 0/1
        'occupied_zones',       # occupied zones / 12
        'candidate_cells',      # candidate cells / 936
    ]
    if version >= 3:
        names += SPATIAL_FEATURE_NAMES
    if version >= 4:
        names += ZONE_SPATIAL_FEATURE_NAMES
    if version >= 5:
        names += ZONE_MAZE_FEATURE_NAMES
    if version >= 6:
        names += ZONE_EXPOSURE_FEATURE_NAMES
    if version >= 7:
        names += ZONE_TOPOLOGY_FEATURE_NAMES
    if version >= 8:
        names += list(AURA_FEATURE_NAMES)
        names += ZONE_SYNERGY_FEATURE_NAMES
    assert len(names) == state_dim(faction, version)
    return names


def state_names_v2(faction):
    """The v2 (17-dim) names only — for interpreting legacy policies."""
    return state_names(faction, version=2)


def action_names(faction):
    """Action names for a faction (build slots pad with unused).

    Build actions are tower x zone: index i*ZONE_DIM+zone. Zones are
    numbered row-major (0-5 top row, 6-11 bottom row).
    """
    towers = build_towers(faction)
    slots = build_slots(faction)
    names = []
    for i in range(slots):
        for zone in range(ZONE_DIM):
            if i < len(towers):
                names.append(f'build_{towers[i]}@z{zone}')
            else:
                names.append(f'build_unused_{i}@z{zone}')
    names += [
        'save',                 # slots*12: skip / save gold
        'upgrade_cheapest',     # slots*12+1: upgrade cheapest tower
    ]
    assert len(names) == action_dim(faction)
    return names


# Canonical state feature names, in the exact order of the state vector.
# MUST match the TypeScript side (RLBrain / episode runner).
# Arcane defaults kept for backward compatibility; use state_names(f)
# for other factions.
STATE_NAMES = state_names('arcane')

ACTION_NAMES = action_names('arcane')

# Towers per build slot (slot i = actions i*ZONE_DIM .. i*ZONE_DIM+11),
# in action order. Arcane default kept for backward compatibility; use
# build_towers(faction) for other factions.
BUILD_TOWERS = FACTION_TOWERS['arcane']

# Reward shaping, as implemented on the TypeScript side. Python only
# consumes these rewards; the terms are documented here so the training
# code and the runner stay in agreement about what the signal means.
reward_terms = {
    'wave_cleared': {
        'value': '+0.1',
        'when': 'each wave cleared',
        'why': 'dense progress signal — without it the agent only learns '
               'from the sparse terminal win/loss.',
    },
    'gold': {
        'value': '+0.002 per gold EARNED, capped at +0.2 per wave',
        'when': 'settled at the next wave boundary; income is '
                '(budget delta + gold spent), so spending is not punished',
        'why': 'rewards economy (kill income) without teaching hoarding: '
               'building lowers the budget, so a raw gold-held term would '
               'penalize the very builds the policy must learn.',
    },
    'life_lost': {
        'value': '-0.05 per life lost (sweepable via RL_REWARD_LIFE_PENALTY)',
        'when': 'when a creep leaks, settled at the next wave boundary',
        'why': 'the actual failure pressure — lives are the loss '
               'condition. Kept small by default: a large penalty '
               'dominates the build reward and teaches hoarding.',
    },
    'gold_spent': {
        'value': '+0.002 per gold spent on a build/upgrade '
                 '(RL_REWARD_BUILD_COEF)',
        'when': 'immediately on the build/upgrade decision',
        'why': 'positive signal for investing in the board, so the leak '
               'penalty cannot teach the agent to sit on gold.',
    },
    'terminal_win': {
        'value': '+1.0',
        'when': 'distributed across the decisions leading to the final '
                'wave, weighted by (1 + gold spent)',
        'why': 'the true objective: beating all 20 waves on hard.',
    },
    'terminal_loss': {
        'value': '-1.0',
        'when': 'distributed like terminal_win',
        'why': 'the true objective, negative side.',
    },
}


def load_trajectories(path):
    """Parse a trajectory JSONL file into episodes.

    Each line is one step:
        {"episode": 0, "step": 3, "state": [...17 floats...],
         "action": 2, "logprob": -1.23, "value": 0.45, "reward": 0.12,
         "mask": [1,1,...86...], "done": false}

    Returns a list of episodes; each episode is a list of step dicts
    sorted by ``step``. Episodes are ordered by their ``episode`` id.
    """
    episodes = {}
    with open(path) as f:
        for line in f:
            line = line.strip()
            if not line:
                continue
            step = json.loads(line)
            episodes.setdefault(step['episode'], []).append(step)
    out = []
    for ep_id in sorted(episodes):
        out.append(sorted(episodes[ep_id], key=lambda s: s['step']))
    return out


def compute_gae(episodes, gamma=0.99, lam=0.95, wave_gamma=None, wave_lam=None):
    """Compute GAE advantages and returns, annotating each step in place.

    For each step t in an episode:
        delta_t = r_t + g_t * V(s_{t+1}) * (1 - done_t) - V(s_t)
        A_t     = delta_t + g_t * l_t * (1 - done_t) * A_{t+1}
        return_t = A_t + V(s_t)

    By default g_t = gamma and l_t = lam for every decision. With
    ``wave_gamma`` set, and steps that carry 'wave', the discount is per
    game wave instead: g_t = wave_gamma ** (wave_{t+1} - wave_t) and
    l_t = wave_lam ** (same), so decisions inside one wave are not
    discounted against each other. A wave holds anywhere from 1 to 15+
    decisions, so a per-decision gamma makes the horizon (in waves)
    depend on how busy the policy is; economy towers that pay back over
    many waves were being discounted away.

    V(s_{t+1}) is the recorded ``value`` of the next step. At a true
    terminal (done=True, not truncated) the bootstrap value is 0. For a
    time/wave-limit truncation, the runner records ``truncated=True`` and
    either a ``bootstrap_value`` (its value estimate for the state after
    the limit) or the last in-limit ``value`` so the critic does not treat
    survival as a zero-value terminal. Backward compatible: episodes
    without truncation metadata behave exactly as before.

    Returns the same episodes list, with 'advantage' and 'return' added
    to every step dict.
    """
    if wave_gamma is not None and wave_lam is None:
        wave_lam = lam
    for ep in episodes:
        per_wave = wave_gamma is not None and all('wave' in s for s in ep)
        last_gae = 0.0
        for t in reversed(range(len(ep))):
            step = ep[t]
            done = bool(step.get('done', t == len(ep) - 1))
            truncated = bool(step.get('truncated', False))
            if t == len(ep) - 1 or done:
                if truncated:
                    # Time-limit truncation: bootstrap V(s_T), don't cut it.
                    if 'bootstrap_value' in step:
                        next_value = float(step['bootstrap_value'])
                    else:
                        next_value = float(step.get('value', 0.0))
                    g = gamma
                    l = lam
                    if per_wave:
                        dw = int(step.get('truncation_wave_delta', 1))
                        g = wave_gamma ** dw
                        l = wave_lam ** dw
                    done_mask = 0.0
                else:
                    next_value = 0.0
                    g = gamma
                    l = lam
                    done_mask = 1.0
            else:
                next_value = float(ep[t + 1]['value'])
                if per_wave:
                    dw = max(0, int(ep[t + 1]['wave']) - int(step['wave']))
                    g = wave_gamma ** dw
                    l = wave_lam ** dw
                else:
                    g = gamma
                    l = lam
                done_mask = 0.0
            value = float(step['value'])
            delta = (float(step['reward'])
                     + g * next_value * (1.0 - done_mask)
                     - value)
            last_gae = delta + g * l * (1.0 - done_mask) * last_gae
            step['advantage'] = last_gae
            step['return'] = last_gae + value
    return episodes


def summary_stats(summary, fallback=None):
    """Merge a runner summary JSON into episode stats.

    The runner's summary format is {"episodes": [{episode, total_reward,
    waveReached, won, steps}, ...]}. Prefer its waveReached/won fields:
    the trajectory-derived wave (max state wave) lags by up to a wave
    because the state is recorded before the wave counter advances, and
    trajectory steps carry no 'won' flag. Top-level win_rate/mean_reward/
    avg_wave keys are also accepted if a future runner writes them.
    Falls back to ``fallback`` (episode_stats output) for anything missing.
    """
    stats = dict(fallback or {})
    if not summary:
        return stats
    eps = summary.get('episodes')
    if isinstance(eps, list) and eps:
        stats['episodes'] = len(eps)
        stats['win_rate'] = float(np.mean([bool(e.get('won', False)) for e in eps]))
        waves = [e.get('waveReached', 0) for e in eps]
        stats['avg_wave'] = float(np.mean(waves))
        stats['median_wave'] = float(np.median(waves))
        stats['max_wave'] = int(max(waves))
        stats['mean_reward'] = float(np.mean([e.get('total_reward', 0.0) for e in eps]))
        stats['mean_length'] = float(np.mean([e.get('steps', 0) for e in eps]))
    for key, aliases in [('win_rate', ('winRate',)),
                         ('mean_reward', ('meanReward',)),
                         ('avg_wave', ('avgWave',))]:
        if stats.get(key) is None:
            for a in aliases:
                if a in summary:
                    stats[key] = summary[a]
                    break
    return stats


def episode_stats(episodes):
    """Aggregate stats from loaded episodes (fallback when no summary)."""
    if not episodes:
        return {'episodes': 0, 'mean_reward': 0.0, 'avg_wave': 0.0,
                'mean_length': 0.0, 'win_rate': None}
    rewards = [sum(s['reward'] for s in ep) for ep in episodes]
    # wave reached = max wave feature (index 0, scaled by /20) in the ep.
    # NOTE: this lags the runner's waveReached by up to a wave (state is
    # recorded before the wave counter advances) — prefer summary_stats.
    waves = [max(s['state'][0] for s in ep) * 20 for ep in episodes]
    wins = None
    if all('won' in ep[-1] for ep in episodes):
        wins = float(np.mean([bool(ep[-1]['won']) for ep in episodes]))
    return {
        'episodes': len(episodes),
        'mean_reward': float(np.mean(rewards)),
        'avg_wave': float(np.mean(waves)),
        'median_wave': float(np.median(waves)),
        'max_wave': int(max(waves)) if waves else 0,
        'mean_length': float(np.mean([len(ep) for ep in episodes])),
        'win_rate': wins,
    }


def _split_work(n_episodes, n_workers, extra_args):
    """Split episodes (and seed args) across workers.

    Returns a list of (episode_count, extra_args) tuples, one per
    worker, in episode order. Seed-bearing args are split so no two
    workers replay the same seed:
    - ``--seeds a,b,c,...`` is chunked across workers;
    - ``--seed-base N`` becomes per-worker bases N + offset;
    - no seed args means random seeds per invocation (no collision
      risk — each worker is a fresh process).
    All other extra args pass through unchanged to every worker.
    """
    extra_args = list(extra_args or [])
    counts = [n_episodes // n_workers + (1 if i < n_episodes % n_workers else 0)
              for i in range(n_workers)]
    counts = [c for c in counts if c > 0]

    def _arg_value(name):
        if name in extra_args:
            idx = extra_args.index(name)
            return extra_args[idx + 1] if idx + 1 < len(extra_args) else None
        return None

    # Expand and slice --map across workers when multiple maps (or 'all') are
    # requested so every worker gets its exact slice of the episode->map cycle.
    map_arg = _arg_value('--map')
    map_chunks = None
    if map_arg is not None:
        raw_maps = (list(STANDARD_MAPS) if map_arg.strip() == 'all'
                    else [m.strip() for m in map_arg.split(',') if m.strip()])
        if len(raw_maps) > 1:
            reps = (n_episodes + len(raw_maps) - 1) // len(raw_maps)
            full_maps = (raw_maps * reps)[:n_episodes]
            map_chunks, m_off = [], 0
            for c in counts:
                map_chunks.append(full_maps[m_off:m_off + c])
                m_off += c

    def _apply_map_chunk(args, worker_idx):
        if map_chunks is not None:
            m_idx = args.index('--map')
            args[m_idx + 1] = ','.join(map_chunks[worker_idx])
        return args

    seeds = _arg_value('--seeds')
    seed_base = _arg_value('--seed-base')
    if seeds is not None:
        seed_list = [s.strip() for s in seeds.split(',') if s.strip()]
        # Fewer seeds than episodes: cycle the list (eval does 50 eps on
        # 25 seeds, each seed twice) — the old sequential path did this.
        if len(seed_list) < n_episodes:
            reps = (n_episodes + len(seed_list) - 1) // len(seed_list)
            seed_list = (seed_list * reps)[:n_episodes]
        chunks, off = [], 0
        for c in counts:
            chunks.append(seed_list[off:off + c])
            off += c
        out = []
        for wi, (c, chunk) in enumerate(zip(counts, chunks)):
            args = [a for a in extra_args]
            idx = args.index('--seeds')
            args[idx + 1] = ','.join(chunk)
            out.append((c, _apply_map_chunk(args, wi)))
        return out
    if seed_base is not None:
        base = int(seed_base)
        out, off = [], 0
        for wi, c in enumerate(counts):
            args = [a for a in extra_args]
            idx = args.index('--seed-base')
            args[idx + 1] = str(base + off)
            out.append((c, _apply_map_chunk(args, wi)))
            off += c
        return out
    return [(c, _apply_map_chunk(list(extra_args), wi))
            for wi, c in enumerate(counts)]


def _runner_cmd(runner_path):
    """Build the node invocation for the episode runner.

    Prefers the esbuild bundle (run_episode.bundle.mjs) when it exists
    next to the .mts runner — plain `node`, no tsx startup tax (~1-4s
    saved per worker spawn). Falls back to `node --import tsx` with a
    warning when the bundle is missing (run
    `node ml/desktop/rl/build-runner.mjs` to build it).
    """
    runner_path = Path(runner_path)
    bundle = runner_path.with_name('run_episode.bundle.mjs')
    if runner_path.suffix == '.mjs' and runner_path.exists():
        return ['node', str(runner_path)]
    if bundle.exists():
        return ['node', str(bundle)]
    print(f'WARNING: runner bundle not found at {bundle} — falling back '
          f'to tsx (slow startup). Run node ml/desktop/rl/build-runner.mjs.',
          file=sys.stderr)
    return ['node', '--import', 'tsx', str(runner_path)]


def _run_one_worker(policy_json, n_episodes, difficulty, traj_path,
                    summary_path, runner_path, extra_args):
    """Run the episode runner once; return (episodes, summary)."""
    cmd = _runner_cmd(runner_path) + [
        '--policy', str(policy_json),
        '--episodes', str(n_episodes),
        '--difficulty', difficulty,
        '--out', str(traj_path),
        '--summary', str(summary_path),
    ]
    if extra_args:
        cmd += list(extra_args)
    result = subprocess.run(cmd, capture_output=True, text=True)
    if result.returncode != 0:
        raise RuntimeError(
            f'episode runner failed (exit {result.returncode}):\n'
            f'stdout: {result.stdout[-2000:]}\n'
            f'stderr: {result.stderr[-2000:]}')
    if result.stdout.strip():
        print(result.stdout.strip()[-2000:])
    episodes = load_trajectories(traj_path) if traj_path.exists() else []
    summary = None
    if summary_path.exists():
        summary = json.loads(summary_path.read_text())
    return episodes, summary


def _merge_parts(traj_path, summary_path, part_traj_paths,
                 part_summary_paths):
    """Merge per-worker trajectory/summary files into the final outputs.

    Episode ids restart at 0 in every part file, so each part's ids are
    shifted by the cumulative episode count of the earlier parts.
    Part files are deleted after a successful merge.
    """
    traj_path = Path(traj_path)
    summary_path = Path(summary_path)
    merged_summaries = []
    offset = 0
    with open(traj_path, 'w') as out_f:
        for part_traj, part_summary in zip(part_traj_paths,
                                           part_summary_paths):
            part_eps = load_trajectories(part_traj) if part_traj.exists() else []
            n_eps = len(part_eps)
            # Rewrite episode ids with the global offset, streaming.
            if part_traj.exists():
                with open(part_traj) as in_f:
                    for line in in_f:
                        line = line.strip()
                        if not line:
                            continue
                        step = json.loads(line)
                        step['episode'] += offset
                        out_f.write(json.dumps(step) + '\n')
            if part_summary.exists():
                part_sum = json.loads(part_summary.read_text())
                for e in part_sum.get('episodes', []):
                    e = dict(e)
                    e['episode'] += offset
                    merged_summaries.append(e)
            offset += n_eps
    summary_path.write_text(
        json.dumps({'episodes': merged_summaries}, indent=2))
    for p in list(part_traj_paths) + list(part_summary_paths):
        try:
            p.unlink()
        except FileNotFoundError:
            pass
    return offset


def collect_trajectories(policy_json, n_episodes, difficulty, traj_path,
                         summary_path, runner_path, extra_args=None,
                         workers=None):
    """Run the TypeScript episode runner and return (episodes, summary).

    This is the episode-granularity equivalent of env.step(): the runner
    loads the policy JSON, plays ``n_episodes`` full games, and writes a
    trajectory JSONL plus a summary JSON.

    Episodes are collected in parallel across ``workers`` Node processes
    (default: CPU count, clamped to ``n_episodes``) and merged into the
    single ``traj_path``/``summary_path`` outputs, so the merged files
    are identical in format to a single-worker run. Each worker gets its
    own trajectory/summary part files and its own slice of the seeds
    (``--seeds``/``--seed-base`` in ``extra_args`` are split, never
    duplicated). A single worker (``workers=1``) behaves exactly as
    before. If any worker fails, the whole call raises RuntimeError.

    Args:
        policy_json: path to the policy weights JSON the runner loads.
        n_episodes: number of episodes to run.
        difficulty: e.g. 'hard'.
        traj_path: where the runner writes trajectories.
        summary_path: where the runner writes its summary JSON.
        runner_path: path to run_episode.mts (TypeScript side) or
            run_episode.bundle.mjs. When given the .mts path, the
            esbuild bundle is preferred if it exists next to it
            (see _runner_cmd); pass the .bundle.mjs path directly to
            force the bundle.
        extra_args: optional extra CLI flags for the runner, e.g.
            ['--deterministic', '--seeds', '100,200'].
        workers: parallel runner processes; default os.cpu_count().

    Returns (episodes, summary dict or None). Raises FileNotFoundError if
    the runner is missing, RuntimeError if the runner exits non-zero.
    Callers that want to survive a failed iteration should catch these.
    """
    runner_path = Path(runner_path)
    if not runner_path.exists():
        raise FileNotFoundError(
            f'episode runner not found: {runner_path} '
            '(TypeScript side — RLBrain + run_episode.mts)')
    traj_path = Path(traj_path)
    summary_path = Path(summary_path)
    traj_path.parent.mkdir(parents=True, exist_ok=True)
    summary_path.parent.mkdir(parents=True, exist_ok=True)

    n_workers = workers if workers is not None else (os.cpu_count() or 4)
    n_workers = max(1, min(int(n_workers), n_episodes))
    if n_workers <= 1:
        return _run_one_worker(policy_json, n_episodes, difficulty,
                               traj_path, summary_path, runner_path,
                               extra_args)

    splits = _split_work(n_episodes, n_workers, extra_args)
    part_trajs = []
    part_summaries = []
    for i, (count, _args) in enumerate(splits):
        part_trajs.append(traj_path.with_name(
            f'{traj_path.stem}-part{i}{traj_path.suffix}'))
        part_summaries.append(summary_path.with_name(
            f'{summary_path.stem}-part{i}{summary_path.suffix}'))

    def _run(idx):
        count, w_args = splits[idx]
        return _run_one_worker(policy_json, count, difficulty,
                               part_trajs[idx], part_summaries[idx],
                               runner_path, w_args)

    with ThreadPoolExecutor(max_workers=len(splits)) as pool:
        # list() forces all futures to resolve; the first exception
        # propagates (subprocess.run releases the GIL while waiting,
        # so threads genuinely overlap here).
        list(pool.map(_run, range(len(splits))))

    _merge_parts(traj_path, summary_path, part_trajs, part_summaries)
    episodes = load_trajectories(traj_path) if traj_path.exists() else []
    summary = None
    if summary_path.exists():
        summary = json.loads(summary_path.read_text())
    return episodes, summary
