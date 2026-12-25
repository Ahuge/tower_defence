"""Verification tests for the RL prototype (ml/desktop/rl/).

Runs without torch: GAE math, trajectory parsing, and BC state
reconstruction are numpy-only (env.py). The policy forward/mask/export
tests run only if torch imports.

Usage:
    python3 ml/desktop/rl/test_rl.py
"""

import json
import sys
import tempfile
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).parent))
import env  # noqa: E402


def test_structured_contract_constants():
    assert env.POLICY_SCHEMA_LEGACY == 1
    assert env.POLICY_SCHEMA_STRUCTURED_V2 == 2
    assert env.ACTION_KINDS == (
        'build', 'upgrade', 'sell', 'send', 'frontierBuy', 'frontierManage', 'wait',
    )
    assert env.MAX_BUILD_SLOTS == 8
    assert env.MAX_TOWER_TARGETS == 32
    assert env.MAX_BRANCH_CHOICES == 4
    assert env.SEND_SLOTS == 8
    assert env.FRONTIER_BUY_SLOTS == 2
    assert env.MAX_OWNED_FRONTIER == 8
    assert env.MANAGE_ACTIONS == ('overcharge', 'dig', 'harvest')
    assert env.STRUCTURED_MASK_NAMES == (
        'kind', 'buildTower', 'buildZone', 'upgradeTarget', 'branch',
        'sellTarget', 'send', 'frontierBuy', 'manageTarget', 'manageAction',
    )
    assert env.STRUCTURED_HEAD_DIM == 116
    assert env.STRUCTURED_STATE_DIM == 441
    assert env.STRUCTURED_STATE_DIM_V2 == 569
    assert env.STRUCTURED_STATE_DIM_V3 == 578
    assert env.STRUCTURED_STATE_DIM_V4 == 591
    assert env.STRUCTURED_STATE_DIM_V5 == 595
    assert env.STRUCTURED_STATE_DIM_V6 == 787
    assert env.STRUCTURED_V4_DIM == 13
    assert env.STRUCTURED_ACTION_HEADS['kind'] == 7
    assert tuple(env.STRUCTURED_ACTION_HEADS) == env.STRUCTURED_HEAD_NAMES
    assert sum(env.STRUCTURED_ACTION_HEADS.values()) == env.STRUCTURED_HEAD_DIM
    assert tuple(env.STRUCTURED_KIND_HEADS) == env.ACTION_KINDS
    print('Structured-v2 contract constants: OK')


def test_board_potential_shaping():
    try:
        import train_ppo
    except ImportError as e:
        print(f'board potential test skipped (torch unavailable: {e})')
        return
    # Structured v2 state: per-tower dmgPerCreep is log1p(dmg)/10 at
    # 441 + 4*i + 1. One tower with dmg=10 in state A, two towers (10 and
    # 5) in state B.
    s0 = [0.0] * env.STRUCTURED_STATE_DIM_V2
    s1 = list(s0)
    s0[441 + 1] = np.log1p(10.0) / 10.0
    s1[441 + 1] = np.log1p(10.0) / 10.0
    s1[441 + 4 + 1] = np.log1p(5.0) / 10.0
    phi = train_ppo.structured_board_potential(np.array([s0, s1], dtype=np.float32))
    assert np.isclose(phi[0], np.log1p(10.0), atol=1e-5), phi
    assert np.isclose(phi[1], np.log1p(15.0), atol=1e-5), phi
    ep = [{'state': s0, 'reward': 1.0}, {'state': s1, 'reward': 2.0}]
    train_ppo.add_potential_shaping([ep], gamma=0.9, coef=0.5)
    exp0 = 1.0 + 0.5 * (0.9 * phi[1] - phi[0])
    exp1 = 2.0 + 0.5 * (0.0 - phi[1])
    assert np.isclose(ep[0]['reward'], exp0, atol=1e-5), ep
    assert np.isclose(ep[1]['reward'], exp1, atol=1e-5), ep
    # No value block (v1 / legacy) -> zero potential, no reward change.
    small = [{'state': [0.0] * env.STRUCTURED_STATE_DIM, 'reward': 0.25}]
    train_ppo.add_potential_shaping([small], gamma=0.99, coef=1.0)
    assert small[0]['reward'] == 0.25
    # Learned MLP potential loader: phi = relu(x0) * label_scale.
    model = {
        'kind': 'structured_board_potential', 'input_dim': 2,
        'label_scale': 10.0,
        'layers': {'w1': [[1.0, 0.0]], 'b1': [0.0],
                   'w2': [[1.0]], 'b2': [0.0],
                   'w3': [[1.0]], 'b3': [0.0]},
    }
    with tempfile.NamedTemporaryFile('w', suffix='.json', delete=False) as f:
        json.dump(model, f)
        p = f.name
    phi_fn = train_ppo.load_structured_potential(p)
    got = phi_fn(np.array([[3.0, 0.0], [0.5, 0.0]], dtype=np.float32))
    assert np.allclose(got, [30.0, 5.0], atol=1e-5), got
    ep = [{'state': [3.0, 0.0], 'reward': 0.0},
          {'state': [0.5, 0.0], 'reward': 0.0}]
    train_ppo.add_potential_shaping([ep], gamma=0.9, coef=0.5, potential_fn=phi_fn)
    assert np.isclose(ep[0]['reward'], 0.5 * (0.9 * 5.0 - 30.0), atol=1e-5)
    assert np.isclose(ep[1]['reward'], 0.5 * (0.0 - 5.0), atol=1e-5)
    print('board potential shaping: OK')


def test_gae_hand_computed():
    # 3-step episode, gamma=0.99, lam=0.95.
    # r = [1.0, 0.0, -1.0], V = [0.5, 0.2, -0.3], done only on last step.
    # delta_2 = -1.0 - (-0.3) = -0.7;            A_2 = -0.7
    # delta_1 = 0.0 + 0.99*(-0.3) - 0.2 = -0.497
    # A_1 = -0.497 + 0.99*0.95*(-0.7) = -1.15535
    # delta_0 = 1.0 + 0.99*0.2 - 0.5 = 0.698
    # A_0 = 0.698 + 0.99*0.95*(-1.15535) = -0.388606675
    ep = [
        {'reward': 1.0, 'value': 0.5, 'done': False},
        {'reward': 0.0, 'value': 0.2, 'done': False},
        {'reward': -1.0, 'value': -0.3, 'done': True},
    ]
    env.compute_gae([ep], gamma=0.99, lam=0.95)
    advs = [s['advantage'] for s in ep]
    rets = [s['return'] for s in ep]
    assert np.allclose(advs, [-0.388606675, -1.15535, -0.7], atol=1e-6), advs
    assert np.allclose(rets, [0.111393325, -0.95535, -1.0], atol=1e-6), rets
    print('GAE 3-step hand-computed: OK', advs)


def test_gae_mid_episode_done():
    # done=True mid-episode must cut the bootstrap (next value = 0).
    ep = [
        {'reward': 0.5, 'value': 0.1, 'done': False},
        {'reward': 0.5, 'value': 0.4, 'done': True},
    ]
    env.compute_gae([ep], gamma=0.99, lam=0.95)
    # delta_1 = 0.5 - 0.4 = 0.1; A_1 = 0.1; ret_1 = 0.5
    # delta_0 = 0.5 + 0.99*0.4 - 0.1 = 0.796; A_0 = 0.796 + 0.9405*0.1
    assert np.isclose(ep[1]['advantage'], 0.1, atol=1e-9)
    assert np.isclose(ep[0]['advantage'], 0.89005, atol=1e-6), ep[0]['advantage']
    assert np.isclose(ep[0]['return'], 0.99005, atol=1e-6)
    print('GAE mid-episode done cutoff: OK')


def test_gae_per_wave():
    # Same rewards/values as the 3-step test, with waves [3, 3, 5].
    ep = lambda: [
        {'reward': 1.0, 'value': 0.5, 'done': False, 'wave': 3},
        {'reward': 0.0, 'value': 0.2, 'done': False, 'wave': 3},
        {'reward': -1.0, 'value': -0.3, 'done': True, 'wave': 5},
    ]
    # Without wave_gamma the wave field is ignored: identical to per-step.
    a = ep(); env.compute_gae([a], gamma=0.99, lam=0.95)
    assert np.allclose([s['advantage'] for s in a],
                       [-0.388606675, -1.15535, -0.7], atol=1e-6)
    # Per wave: step 0->1 is the same wave (g = l = 1), 1->2 spans 2 waves.
    b = ep(); env.compute_gae([b], gamma=0.99, lam=0.95, wave_gamma=0.9, wave_lam=0.8)
    # A_2 = -0.7
    # delta_1 = 0 + 0.81*(-0.3) - 0.2 = -0.443; A_1 = -0.443 + 0.81*0.64*(-0.7) = -0.80588
    # delta_0 = 1 + 0.2 - 0.5 = 0.7;            A_0 = 0.7 + (-0.80588) = -0.10588
    assert np.allclose([s['advantage'] for s in b], [-0.10588, -0.80588, -0.7], atol=1e-6), \
        [s['advantage'] for s in b]
    # Episodes from an old runner (no wave field) fall back to per-step.
    c = [{k: v for k, v in s.items() if k != 'wave'} for s in ep()]
    env.compute_gae([c], gamma=0.99, lam=0.95, wave_gamma=0.9, wave_lam=0.8)
    assert np.allclose([s['advantage'] for s in c],
                       [-0.388606675, -1.15535, -0.7], atol=1e-6)
    print('GAE per-wave discount: OK')


def test_load_trajectories():
    lines = [
        {'episode': 1, 'step': 1, 'state': [0.0] * 17, 'action': 0,
         'logprob': -1.0, 'value': 0.0, 'reward': 0.1,
         'mask': [1] * 9, 'done': True},
        {'episode': 0, 'step': 0, 'state': [0.0] * 17, 'action': 2,
         'logprob': -1.2, 'value': 0.1, 'reward': 0.0,
         'mask': [1] * 9, 'done': False},
        {'episode': 1, 'step': 0, 'state': [0.0] * 17, 'action': 7,
         'logprob': -0.5, 'value': 0.2, 'reward': 0.0,
         'mask': [1] * 9, 'done': False},
    ]
    with tempfile.NamedTemporaryFile('w', suffix='.jsonl', delete=False) as f:
        for row in lines:
            f.write(json.dumps(row) + '\n')
        path = f.name
    eps = env.load_trajectories(path)
    assert len(eps) == 2 and len(eps[0]) == 1 and len(eps[1]) == 2
    assert eps[1][0]['step'] == 0 and eps[1][1]['step'] == 1  # sorted
    print('load_trajectories grouping/sorting: OK')


def test_bc_state_reconstruction():
    try:
        import train_ppo
    except ImportError as e:
        print(f'BC test skipped (torch unavailable: {e})')
        return
    ex = {'faction': 'arcane', 'wave': 10, 'towerId': 'arcane_storm',
          'chosen': [7, 14],
          'board': [['arcane_bolt', 1, 13], ['arcane_bolt', 2, 13],
                    ['arcane_frost', 5, 10]]}
    rec = train_ppo.reconstruct_bc_state(ex)
    assert rec is not None
    state, action = rec
    assert len(state) == 17, len(state)
    # storm is build slot 2; [7, 14] is col bucket 1, row bucket 1 -> zone 7.
    assert action == 2 * env.ZONE_DIM + 7, action
    assert state[0] == 0.5 and state[1] == 1.0 and state[2] == 1.0
    assert state[3] == 0.03  # 3 towers / 100
    assert state[4] == 0.1 and state[5] == 0.05 and state[6] == 0.0
    # Board zones: (1,13) and (2,13) -> 6, (5,10) -> 0. Two occupied.
    assert np.isclose(state[15], 2 / env.ZONE_DIM), state[15]
    assert state[16] == 0.5
    # Non-build tower (e.g. conduit) is skipped, not crashed on.
    assert train_ppo.reconstruct_bc_state(
        {'wave': 0, 'towerId': 'arcane_conduit', 'chosen': [1, 1],
         'board': []}) is None
    # Missing placement cell is skipped (v2 needs a zone).
    assert train_ppo.reconstruct_bc_state(
        {'wave': 0, 'towerId': 'arcane_bolt', 'board': []}) is None
    # Real data: arcane examples exist and reconstruct to 17 dims.
    states, actions = train_ppo.load_bc_data(
        train_ppo.DEFAULT_BC_DATA, 'arcane')
    assert states is not None and states.shape[1] == 17
    print(f'BC state reconstruction: OK ({len(states)} arcane examples)')


def test_policy_forward_mask_export():
    try:
        import torch
        from policy import ActorCritic
    except ImportError as e:
        print(f'policy test skipped (torch unavailable: {e})')
        return
    torch.manual_seed(0)
    model = ActorCritic()
    x = torch.randn(4, 17)
    logits, value = model(x)
    assert logits.shape == (4, env.ACTION_DIM), logits.shape
    assert value.shape == (4, 1), value.shape
    # Masking: invalid actions get ~0 probability after softmax.
    mask = torch.ones(4, env.ACTION_DIM)
    mask[:, 3:] = 0  # only actions 0-2 valid
    logits_m, _ = model(x, mask)
    probs = torch.softmax(logits_m, dim=-1)
    assert torch.allclose(probs[:, 3:], torch.zeros(4, env.ACTION_DIM - 3), atol=1e-6)
    assert torch.allclose(probs.sum(-1), torch.ones(4), atol=1e-6)
    # act() returns a valid action / sane logprob / value.
    a, lp, v = model.act(torch.randn(17), torch.ones(env.ACTION_DIM))
    assert 0 <= a < env.ACTION_DIM and lp <= 0.0
    # Export -> load round trip preserves weights exactly.
    with tempfile.TemporaryDirectory() as d:
        p = Path(d) / 'policy.json'
        model.export_json(p)
        data = json.loads(p.read_text())
        assert data['state_dim'] == 17 and data['hidden'] == [128, 64]
        assert data['action_dim'] == env.ACTION_DIM
        assert data['policySchema'] == env.POLICY_SCHEMA_LEGACY
        assert data['actionContract'] == 'legacy-zone'
        assert len(data['layers']['trunk1_w']) == 128
        assert len(data['layers']['trunk1_w'][0]) == 17
        assert len(data['layers']['policy_w']) == env.ACTION_DIM
        model2 = ActorCritic.load_json(p)
        for k in model.state_dict():
            assert torch.equal(model.state_dict()[k], model2.state_dict()[k]), k
    print('policy forward shapes / masking / export-load round trip: OK')


def test_init_from_scorer_shape_mismatch():
    try:
        import torch
        from policy import ActorCritic
    except ImportError as e:
        print(f'scorer test skipped (torch unavailable: {e})')
        return
    # Fake scorer checkpoint: 11->128->64->1, same key layout as train_gpu.py.
    sd = {
        'net.0.weight': torch.randn(128, 11),
        'net.0.bias': torch.randn(128),
        'net.3.weight': torch.randn(64, 128),
        'net.3.bias': torch.randn(64),
        'net.6.weight': torch.randn(1, 64),
        'net.6.bias': torch.randn(1),
    }
    with tempfile.TemporaryDirectory() as d:
        p = Path(d) / 'scorer-arcane.pt'
        torch.save(sd, p)
        model = ActorCritic()
        before_trunk1 = model.trunk1.weight.clone()
        transferred = model.init_from_scorer(p)
        # trunk2 + value head transfer; trunk1 skipped (11 vs 17 inputs).
        assert 'trunk2.weight' in transferred, transferred
        assert 'value_head.weight' in transferred, transferred
        assert 'trunk1.weight' not in transferred
        assert torch.equal(model.trunk1.weight, before_trunk1)
        assert torch.equal(model.trunk2.weight, sd['net.3.weight'])
        assert torch.equal(model.value_head.weight, sd['net.6.weight'])
    print('init_from_scorer (transfer + shape-mismatch skip): OK')


def test_decoupled_res_policy():
    try:
        import torch
        from policy import ActorCritic
    except ImportError as e:
        print(f'decoupled_res test skipped (torch unavailable: {e})')
        return
    torch.manual_seed(42)
    model = ActorCritic(state_dim=env.STATE_DIM_V4, hidden=[128, 128],
                        action_dim=env.ACTION_DIM, arch='decoupled_res')
    x = torch.randn(3, env.STATE_DIM_V4)
    logits, value = model(x)
    assert logits.shape == (3, env.ACTION_DIM)
    assert value.shape == (3, 1)
    with tempfile.TemporaryDirectory() as d:
        p = Path(d) / 'policy_v4.json'
        model.export_json(p)
        data = json.loads(p.read_text())
        assert data['arch'] == 'decoupled_res'
        assert data['state_dim'] == env.STATE_DIM_V4
        model2 = ActorCritic.load_json(p)
        logits2, value2 = model2(x)
        assert torch.allclose(logits, logits2, atol=1e-6)
        assert torch.allclose(value, value2, atol=1e-6)
    print('decoupled_res policy forward / export-load round trip: OK')


def test_split_work_map_distribution():
    work = env._split_work(8, 3, ['--faction', 'arcane', '--map', 'all', '--seed-base', '100'])
    assert [c for c, _ in work] == [3, 3, 2]
    all_maps = []
    for c, args in work:
        m = args[args.index('--map') + 1].split(',')
        assert len(m) == c
        all_maps.extend(m)
    assert all_maps == env.STANDARD_MAPS
    print('split_work --map all distribution: OK')


def test_per_faction_action_and_state_dims():
    # Arcane keeps the classic 7-slot / 86-action / 17-dim contract.
    assert env.build_slots('arcane') == 7
    assert env.action_dim('arcane') == env.ACTION_DIM == 86
    assert env.state_dim('arcane', 2) == env.STATE_DIM == 17
    assert env.state_dim('arcane', 7) == env.STATE_DIM_V7 == 94
    assert env.state_dim('arcane', 8) == env.STATE_DIM_V8 == 122
    assert len(env.action_names('arcane')) == 86
    assert len(env.state_names('arcane', 8)) == 122
    # v9: semantic entity-token pack (1907 dims), layout offsets mirrored
    # with RLBrain.ts and the EntitySetActorCritic token block specs.
    assert env.STRUCTURED_TOWER_DEF_V2_DIM == 28
    assert env.STRUCTURED_V9_GLOBAL_DIM == 75
    assert env.STRUCTURED_V9_BUILD_START == 75
    assert env.STRUCTURED_V9_TOWER_START == 331
    assert env.STRUCTURED_V9_ZONE_START == 1611
    assert env.STRUCTURED_V9_FRONTIER_START == 1827
    assert env.STRUCTURED_STATE_DIM_V9 == 1907
    assert env.state_dim('arcane', 9) == 1907
    names_v9 = env.state_names('arcane', 9)
    assert len(names_v9) == 1907
    assert names_v9[0] == 'v9_global_core_0'
    assert names_v9[env.STRUCTURED_V9_BUILD_START] == 'v9_build0_0'
    assert names_v9[env.STRUCTURED_V9_TOWER_START] == 'v9_tower0_0'
    assert names_v9[env.STRUCTURED_V9_ZONE_START] == 'v9_zone0_0'
    assert names_v9[env.STRUCTURED_V9_FRONTIER_START] == 'v9_frontier0_0'

    # 8-tower factions get one extra build slot and one extra base feature.
    for f in ('mechanical', 'nature', 'aliens'):
        assert env.build_slots(f) == 8
        assert env.action_dim(f) == 98
        assert env.state_dim(f, 7) == 95
        assert len(env.action_names(f)) == 98
        assert len(env.state_names(f, 7)) == 95
        assert env.state_dim(f, 8) == 123
        assert len(env.state_names(f, 8)) == 123

    # Every fixed-roster faction has a complete, consistent contract.
    for f in env.RL_FACTIONS:
        towers = env.build_towers(f)
        slots = env.build_slots(f)
        names = env.action_names(f)
        assert len(names) == slots * env.ZONE_DIM + 2
        assert names[-2] == 'save' and names[-1] == 'upgrade_cheapest'
        for i, t in enumerate(towers):
            assert names[i * env.ZONE_DIM] == f'build_{t}@z0'
        for v in (2, 3, 4, 5, 6, 7):
            assert len(env.state_names(f, v)) == env.state_dim(f, v)
    print('per-faction action/state dims: OK')


def test_soft_distillation_loss():
    """One-hot soft targets must reproduce the hard joint NLL from evaluate()."""
    try:
        import torch
    except ImportError:
        print('soft distillation loss: SKIPPED (no torch)')
        return
    from policy import StructuredActorCritic, HEAD_OFFSETS
    from distill_structured import soft_loss
    torch.manual_seed(1)
    m = StructuredActorCritic(hidden=16)
    names = env.STRUCTURED_HEAD_NAMES
    nT = env.STRUCTURED_ACTION_HEADS['buildTower']
    nZ = env.STRUCTURED_ACTION_HEADS['buildZone']
    B = 6
    states = torch.rand(B, env.STRUCTURED_STATE_DIM)
    masks = torch.ones(B, env.STRUCTURED_HEAD_DIM)
    heads = torch.full((B, len(names)), -1, dtype=torch.long)
    q = {'kind': torch.zeros(B, len(env.ACTION_KINDS)), 'tower': torch.zeros(B, nT),
         'zone': torch.zeros(B, nT, nZ), 'up': torch.full((B,), -1, dtype=torch.long),
         'branch': torch.full((B,), -1, dtype=torch.long)}
    for b in range(B):
        kind = ['build', 'wait', 'upgrade'][b % 3]
        k = env.ACTION_KINDS.index(kind)
        heads[b, 0] = k
        q['kind'][b, k] = 1
        if kind == 'build':
            t, z = b % nT, (2 * b) % nZ
            heads[b, names.index('buildTower')] = t
            heads[b, names.index('buildZone')] = z
            q['tower'][b, t] = 1
            q['zone'][b, t, z] = 1
        elif kind == 'upgrade':
            heads[b, names.index('upgradeTarget')] = 1
            heads[b, names.index('branch')] = 0
            q['up'][b], q['branch'][b] = 1, 0
    lp, _, _ = m.evaluate(states, heads, masks)
    feats, _ = m.trunk(states)
    sl = soft_loss(m, feats, masks, q)
    assert torch.allclose(sl, -lp, atol=1e-5), (sl, -lp)
    print('soft distillation loss: OK')


def test_entity_pointer_policy():
    try:
        import torch
    except ImportError:
        print('entity pointer policy: SKIPPED (no torch)')
        return
    from policy import EntityPointerActorCritic, HEAD_OFFSETS, load_any_policy
    from train_ppo import ppo_update
    torch.manual_seed(0)
    m = EntityPointerActorCritic(hidden=16)
    B = 6
    states = torch.rand(B, env.STRUCTURED_STATE_DIM_V6)
    masks = torch.zeros(B, env.STRUCTURED_HEAD_DIM)
    heads = torch.full((B, len(env.STRUCTURED_HEAD_NAMES)), -1, dtype=torch.long)
    for b in range(B):
        kind = env.ACTION_KINDS[b % len(env.ACTION_KINDS)]
        heads[b, 0] = env.ACTION_KINDS.index(kind)
        masks[b, HEAD_OFFSETS['kind'][0] + heads[b, 0]] = 1
        for h in env.STRUCTURED_KIND_HEADS[kind]:
            lo, hi = HEAD_OFFSETS[h]
            masks[b, lo:hi] = 1
            heads[b, env.STRUCTURED_HEAD_NAMES.index(h)] = (hi - lo) - 1
    lp, ent, v = m.evaluate(states, heads, masks)
    assert lp.shape == (B,) and ent.shape == (B,) and v.shape == (B,)
    assert torch.isfinite(lp).all() and torch.isfinite(ent).all()
    with tempfile.TemporaryDirectory() as d:
        path = Path(d) / 'ep.json'
        m.export_json(path)
        m2 = load_any_policy(path)
        assert isinstance(m2, EntityPointerActorCritic)
        lp2, _, v2 = m2.evaluate(states, heads, masks)
        assert torch.allclose(lp, lp2, atol=1e-5) and torch.allclose(v, v2, atol=1e-5)
    batch = {
        'states': states.numpy(), 'heads': heads.numpy(),
        'actions': np.zeros(B, dtype=np.int64),
        'old_logprobs': lp.detach().numpy(), 'old_values': v.detach().numpy(),
        'masks': masks.numpy(),
        'advantages': np.linspace(-1, 1, B).astype(np.float32),
        'returns': np.ones(B, dtype=np.float32),
    }
    stats = ppo_update(m, torch.optim.Adam(m.parameters(), lr=1e-3), batch,
                       torch.device('cpu'), 0.2, 1, 4, 0.01, 0.5)
    assert all(np.isfinite(x) for x in stats.values())
    print('entity/pointer schema-2 policy: OK')


def test_entity_pointer_grid4_policy():
    try:
        import torch
    except ImportError:
        print('entity pointer grid4 policy: SKIPPED (no torch)')
        return
    from policy import EntityPointerActorCritic, HEAD_OFFSETS, load_any_policy
    from train_ppo import ppo_update
    torch.manual_seed(0)
    m = EntityPointerActorCritic(hidden=16, placement='grid4')
    B = 6
    states = torch.rand(B, env.STRUCTURED_STATE_DIM_V6)
    masks = torch.zeros(B, env.STRUCTURED_HEAD_DIM)
    heads = torch.full((B, len(env.STRUCTURED_HEAD_NAMES)), -1, dtype=torch.long)
    names = env.STRUCTURED_HEAD_NAMES
    cell_features = torch.rand(B, 4, 9)
    for b in range(B):
        kind = env.ACTION_KINDS[b % len(env.ACTION_KINDS)]
        heads[b, 0] = env.ACTION_KINDS.index(kind)
        masks[b, HEAD_OFFSETS['kind'][0] + heads[b, 0]] = 1
        used = list(env.STRUCTURED_KIND_HEADS[kind])
        if kind == 'build':
            used.append('branch')
        for h in used:
            lo, hi = HEAD_OFFSETS[h]
            masks[b, lo:hi] = 1
            heads[b, names.index(h)] = (hi - lo) - 1
    lp, ent, v = m.evaluate(states, heads, masks, cell_features=cell_features)
    assert lp.shape == (B,) and ent.shape == (B,) and v.shape == (B,)
    assert torch.isfinite(lp).all() and torch.isfinite(ent).all()
    with tempfile.TemporaryDirectory() as d:
        path = Path(d) / 'grid4.json'
        m.export_json(path)
        data = json.loads(path.read_text())
        assert data['placement'] == 'grid4'
        assert data['structured_state_version'] == 6
        assert data['state_dim'] == env.STRUCTURED_STATE_DIM_V6
        m2 = load_any_policy(path)
        assert isinstance(m2, EntityPointerActorCritic)
        lp2, _, v2 = m2.evaluate(states, heads, masks, cell_features=cell_features)
        assert torch.allclose(lp, lp2, atol=1e-5) and torch.allclose(v, v2, atol=1e-5)
    batch = {
        'states': states.numpy(), 'heads': heads.numpy(),
        'actions': np.zeros(B, dtype=np.int64),
        'old_logprobs': lp.detach().numpy(), 'old_values': v.detach().numpy(),
        'masks': masks.numpy(),
        'cell_features': cell_features.numpy(),
        'advantages': np.linspace(-1, 1, B).astype(np.float32),
        'returns': np.ones(B, dtype=np.float32),
    }
    # lr_final etc not needed; just make sure finite stats on grid4 batch
    stats = ppo_update(m, torch.optim.Adam(m.parameters(), lr=1e-3), batch,
                       torch.device('cpu'), 0.2, 1, 4, 0.01, 0.5)
    assert all(np.isfinite(x) for x in stats.values())
    print('entity/pointer grid4 policy: OK')



def test_residual_entity_pointer_policy():
    try:
        import torch
    except ImportError:
        print('residual entity pointer policy: SKIPPED (no torch)')
        return
    from policy import (ResidualEntityPointerActorCritic, HEAD_OFFSETS,
                        load_any_policy)
    from train_ppo import ppo_update
    torch.manual_seed(0)
    m = ResidualEntityPointerActorCritic(hidden=16)
    # Zero-init residual heads must produce zero delta from the base policy.
    B = 6
    states = torch.rand(B, env.STRUCTURED_STATE_DIM_V6)
    masks = torch.zeros(B, env.STRUCTURED_HEAD_DIM)
    heads = torch.full((B, len(env.STRUCTURED_HEAD_NAMES)), -1, dtype=torch.long)
    names = env.STRUCTURED_HEAD_NAMES
    for b in range(B):
        kind = env.ACTION_KINDS[b % len(env.ACTION_KINDS)]
        k = env.ACTION_KINDS.index(kind)
        heads[b, 0] = k
        masks[b, HEAD_OFFSETS['kind'][0] + k] = 1
        for h in env.STRUCTURED_KIND_HEADS[kind]:
            lo, hi = HEAD_OFFSETS[h]
            masks[b, lo:hi] = 1
            heads[b, names.index(h)] = (hi - lo) - 1
    with torch.no_grad():
        lp0, ent0, v0 = m.evaluate(states, heads, masks)
        # Perturb base_heads; zero residual must still match base-only path.
        for p in m.base_heads.parameters():
            p.normal_(0, 0.1)
        lp1, ent1, v1 = m.evaluate(states, heads, masks)
        assert torch.allclose(v0, v1)
        # Residual heads still zero -> logits unchanged by residual module.
        feats, val, toks = m._encode(states)
        for h in ['kind', 'buildTower', 'buildZone', 'branch', 'manageAction']:
            j = names.index(h)
            parent = env.STRUCTURED_HEAD_PARENTS.get(h)
            pidx = heads[:, names.index(parent)] if parent else None
            logits = m.head_logits(h, feats, pidx, toks)
            base = m.base_head_logits(h, feats, pidx)
            assert torch.allclose(logits, base, atol=1e-7)
        # Now randomize residual heads/tokens and check finite rescaled eval.
        for n, p in m.named_parameters():
            if n.startswith(('res_heads', 'build_token', 'tower_token',
                             'frontier_token', 'zone_token')):
                p.normal_(0, 0.2)
        lp, ent, v = m.evaluate(states, heads, masks)
    assert lp.shape == (B,) and ent.shape == (B,) and v.shape == (B,)
    assert torch.isfinite(lp).all() and torch.isfinite(ent).all()
    with tempfile.TemporaryDirectory() as d:
        path = Path(d) / 'res.json'
        m.export_json(path)
        data = json.loads(path.read_text())
        assert data['arch'] == 'entity_pointer_residual'
        assert data['structured_state_version'] == 6
        m2 = load_any_policy(path)
        assert isinstance(m2, ResidualEntityPointerActorCritic)
        lp2, _, v2 = m2.evaluate(states, heads, masks)
        assert torch.allclose(lp, lp2, atol=1e-5)
        assert torch.allclose(v, v2, atol=1e-5)
    batch = {
        'states': states.numpy(), 'heads': heads.numpy(),
        'actions': np.zeros(B, dtype=np.int64),
        'old_logprobs': lp.detach().numpy(), 'old_values': v.detach().numpy(),
        'masks': masks.numpy(),
        'advantages': np.linspace(-1, 1, B).astype(np.float32),
        'returns': np.ones(B, dtype=np.float32),
    }
    stats = ppo_update(m, torch.optim.Adam(m.parameters(), lr=1e-3), batch,
                       torch.device('cpu'), 0.2, 1, 4, 0.01, 0.5)
    assert all(np.isfinite(x) for x in stats.values())
    print('residual entity/pointer schema-2 policy: OK')


def test_structured_policy():
    try:
        import torch
    except ImportError:
        print('structured policy: SKIPPED (no torch)')
        return
    from policy import StructuredActorCritic, HEAD_OFFSETS, load_any_policy
    from train_ppo import ppo_update
    torch.manual_seed(0)
    m = StructuredActorCritic(hidden=16)
    B = 12
    states = torch.rand(B, env.STRUCTURED_STATE_DIM)
    masks = torch.zeros(B, env.STRUCTURED_HEAD_DIM)
    heads = torch.full((B, len(env.STRUCTURED_HEAD_NAMES)), -1, dtype=torch.long)
    for b in range(B):
        kind = env.ACTION_KINDS[b % len(env.ACTION_KINDS)]
        heads[b, 0] = env.ACTION_KINDS.index(kind)
        masks[b, HEAD_OFFSETS['kind'][0] + heads[b, 0]] = 1
        for h in env.STRUCTURED_KIND_HEADS[kind]:
            lo, hi = HEAD_OFFSETS[h]
            masks[b, lo:hi] = 1  # unused heads keep all-zero masks
            heads[b, env.STRUCTURED_HEAD_NAMES.index(h)] = (hi - lo) - 1
    lp, ent, v = m.evaluate(states, heads, masks)
    assert lp.shape == (B,) and ent.shape == (B,) and v.shape == (B,)
    assert torch.isfinite(lp).all() and torch.isfinite(ent).all()
    assert (lp <= 0).all()
    # wait rows: only the kind head contributes; kind mask has one valid entry
    wait_rows = heads[:, 0] == env.ACTION_KINDS.index('wait')
    assert torch.allclose(lp[wait_rows], torch.zeros_like(lp[wait_rows]), atol=1e-6)

    with tempfile.TemporaryDirectory() as d:
        path = Path(d) / 's2.json'
        m.export_json(path)
        data = json.loads(path.read_text())
        assert data['policySchema'] == 2 and data['actionContract'] == 'factorized-v2'
        assert data['state_dim'] == env.STRUCTURED_STATE_DIM
        m2 = load_any_policy(path)
        lp2, _, v2 = m2.evaluate(states, heads, masks)
        assert torch.allclose(lp, lp2, atol=1e-6) and torch.allclose(v, v2, atol=1e-6)

    batch = {
        'states': states.numpy(), 'heads': heads.numpy(),
        'actions': np.zeros(B, dtype=np.int64),
        'old_logprobs': lp.detach().numpy(), 'old_values': v.detach().numpy(),
        'masks': masks.numpy(),
        'advantages': np.linspace(-1, 1, B).astype(np.float32),
        'returns': np.ones(B, dtype=np.float32),
    }
    opt = torch.optim.Adam(m.parameters(), lr=1e-3)
    stats = ppo_update(m, opt, batch, torch.device('cpu'), 0.2, 2, 4, 0.01, 0.5)
    assert all(np.isfinite(v) for v in stats.values())

    # Critic warmup leaves the actor (trunk + heads) untouched.
    actor_before = {k: t.clone() for k, t in m.state_dict().items()
                    if k.startswith(('actor_', 'heads.'))}
    critic_before = m.value_head.weight.clone()
    ppo_update(m, torch.optim.Adam(m.parameters(), lr=1e-3), batch,
               torch.device('cpu'), 0.2, 2, 4, 0.01, 0.5, critic_only=True)
    for k, t in m.state_dict().items():
        if k in actor_before:
            assert torch.equal(t, actor_before[k]), f'critic warmup moved {k}'
    assert not torch.equal(m.value_head.weight, critic_before)

    # Teacher anchor raises the teacher labels' log-prob even with zero advantages.
    anchor = (states, heads, masks, None)
    zero_adv = dict(batch, advantages=np.zeros(B, dtype=np.float32))
    lp_before = m.evaluate(states, heads, masks)[0].sum().item()
    for _ in range(5):
        ppo_update(m, torch.optim.Adam(m.parameters(), lr=1e-3), zero_adv,
                   torch.device('cpu'), 0.2, 2, 4, 0.0, 0.0,
                   anchor=anchor, anchor_coef=1.0)
    assert m.evaluate(states, heads, masks)[0].sum().item() > lp_before

    # Soft anchor: a 50/50 teacher kind split pulls the policy toward 50/50.
    from distill_structured import soft_loss
    nT = env.STRUCTURED_ACTION_HEADS['buildTower']
    nZ = env.STRUCTURED_ACTION_HEADS['buildZone']
    q = {'kind': torch.zeros(B, len(env.ACTION_KINDS)), 'tower': torch.zeros(B, nT),
         'zone': torch.zeros(B, nT, nZ), 'up': torch.full((B,), -1, dtype=torch.long),
         'branch': torch.full((B,), -1, dtype=torch.long)}
    q['kind'][:, env.ACTION_KINDS.index('build')] = 0.5
    q['kind'][:, env.ACTION_KINDS.index('wait')] = 0.5
    q['tower'][:, 0] = 1.0
    q['zone'][:, 0, 0] = 1.0
    full_mask = torch.ones_like(masks)
    soft_anchor = (states, heads, full_mask, q)
    sl_before = soft_loss(m, m.trunk(states)[0], full_mask, q).mean().item()
    for _ in range(5):
        ppo_update(m, torch.optim.Adam(m.parameters(), lr=1e-3), zero_adv,
                   torch.device('cpu'), 0.2, 2, 4, 0.0, 0.0,
                   anchor=soft_anchor, anchor_coef=1.0)
    assert soft_loss(m, m.trunk(states)[0], full_mask, q).mean().item() < sl_before
    print('structured policy evaluate / export-load / PPO step / warmup / anchor: OK')


def test_gae_truncation_bootstrap():
    """Time-limit truncation bootstraps V(s_T); death does not."""
    trunc = [
        {'reward': 0.0, 'value': 1.0, 'done': False},
        {'reward': 0.5, 'value': 2.0, 'done': True, 'truncated': True,
         'bootstrap_value': 3.0},
    ]
    env.compute_gae([trunc], gamma=0.9, lam=1.0)
    # A_1 = 0.5 + 0.9*3 - 2 = 1.2; A_0 = 0 + 0.9*2 - 1 + 0.9*1.2 = 1.88
    assert np.allclose([s['advantage'] for s in trunc], [1.88, 1.2]), trunc
    assert np.allclose([s['return'] for s in trunc], [2.88, 3.2])

    death = [
        {'reward': 0.0, 'value': 1.0, 'done': False},
        {'reward': -1.0, 'value': 2.0, 'done': True},
    ]
    env.compute_gae([death], gamma=0.9, lam=1.0)
    # A_1 = -1 - 2 = -3; A_0 = 0 + 0.9*2 - 1 + 0.9*(-3) = -1.9
    assert np.allclose([s['advantage'] for s in death], [-1.9, -3.0])
    print('GAE truncation bootstrap vs death terminal: OK')


def test_potential_shaping_truncation_and_wave_gamma():
    import sys
    if 'torch' not in sys.modules:
        try:
            import torch  # noqa: F401
        except ImportError:
            print('potential shaping truncation: SKIPPED (no torch)')
            return
    import train_ppo
    s0 = [0.0] * env.STRUCTURED_STATE_DIM_V2
    s1 = list(s0)
    s0[441 + 1] = np.log1p(10.0) / 10.0
    s1[441 + 1] = np.log1p(20.0) / 10.0
    phi = train_ppo.structured_board_potential(np.array([s0, s1], dtype=np.float32))

    # Truncation keeps phi(s_T) rather than forcing it to 0.
    ep = [{'state': s0, 'reward': 0.0, 'wave': 5},
          {'state': s1, 'reward': 0.0, 'wave': 6, 'truncated': True}]
    train_ppo.add_potential_shaping([ep], gamma=0.9, coef=1.0,
                                    wave_gamma=0.5, wave_lam=0.9)
    assert np.isclose(ep[0]['reward'], 0.5 * phi[1] - phi[0], atol=1e-5)
    assert np.isclose(ep[1]['reward'], 0.5 * phi[1] - phi[1], atol=1e-5), ep[1]

    # True terminal still has next potential 0.
    ep2 = [{'state': s0, 'reward': 0.0, 'wave': 5},
           {'state': s1, 'reward': 0.0, 'wave': 6}]
    train_ppo.add_potential_shaping([ep2], gamma=0.9, coef=1.0,
                                    wave_gamma=0.5, wave_lam=0.9)
    assert np.isclose(ep2[1]['reward'], -phi[1], atol=1e-5)
    print('potential shaping truncation + wave-gamma: OK')


def test_grouped_advantage_normalization():
    from train_ppo import normalize_advantages_by_group
    batch = {
        'advantages': np.array([1.0, 2.0, 3.0, 10.0, 20.0, 30.0], dtype=np.float32),
        'groups': np.array(['endless', 'endless', 'endless',
                            'standard', 'standard', 'standard'], dtype=object),
    }
    normalize_advantages_by_group(batch)
    adv = batch['advantages']
    for sl in (slice(0, 3), slice(3, 6)):
        assert abs(float(adv[sl].mean())) < 1e-6, adv
        assert abs(float(adv[sl].std()) - 1.0) < 1e-5, adv
    # Different raw scales both become unit variance; the standard
    # group's large raw values do not dominate the endless group.
    assert np.allclose(adv[3:], [-1.2247449, 0.0, 1.2247449], atol=1e-5)
    assert np.allclose(adv[:3], [-1.2247449, 0.0, 1.2247449], atol=1e-5)

    no_groups = {'advantages': np.array([1.0, 2.0, 3.0], dtype=np.float32)}
    normalize_advantages_by_group(no_groups)
    assert abs(float(no_groups['advantages'].mean())) < 1e-6
    print('grouped advantage normalization: OK')


def test_base_kl_exact_and_gradient_direction():
    try:
        import torch
    except ImportError:
        print('base KL: SKIPPED (no torch)')
        return
    import copy
    from policy import StructuredActorCritic
    from train_ppo import _structured_kl_to_base
    torch.manual_seed(0)
    m = StructuredActorCritic(hidden=16)
    base = copy.deepcopy(m)
    B = 8
    states = torch.rand(B, env.STRUCTURED_STATE_DIM)
    masks = torch.ones(B, env.STRUCTURED_HEAD_DIM)
    heads = torch.full((B, len(env.STRUCTURED_HEAD_NAMES)), -1, dtype=torch.long)
    for b in range(B):
        kind = ['build', 'wait', 'upgrade'][b % 3]
        heads[b, 0] = env.ACTION_KINDS.index(kind)
        if kind == 'build':
            heads[b, env.STRUCTURED_HEAD_NAMES.index('buildTower')] = b % 8
            heads[b, env.STRUCTURED_HEAD_NAMES.index('buildZone')] = b % 12
        elif kind == 'upgrade':
            heads[b, env.STRUCTURED_HEAD_NAMES.index('upgradeTarget')] = 1
            heads[b, env.STRUCTURED_HEAD_NAMES.index('branch')] = 0

    # Identical policies have exactly zero KL.
    assert abs(_structured_kl_to_base(m, base, states, heads, masks).item()) < 1e-7

    # Shift the base distribution: minimizing KL must move the policy
    # TOWARD the base (the old detached-logprob bug moved it away).
    with torch.no_grad():
        base.heads['kind'].bias[env.ACTION_KINDS.index('build')] += 2.0
    target = torch.full((len(env.ACTION_KINDS),),
                        base.heads['kind'].bias[0].item())
    opt = torch.optim.SGD(m.parameters(), lr=1.0)
    for _ in range(15):
        opt.zero_grad()
        loss = _structured_kl_to_base(m, base, states, heads, masks)
        loss.backward()
        opt.step()
    bias = m.heads['kind'].bias.detach()
    base_bias = base.heads['kind'].bias.detach()
    assert bias[0] > 2.5, (bias, base_bias)
    # The old (new_logprob - detached base_logprob) objective pushed the
    # sampled build logprob down, i.e. bias[0] toward -inf, not +2.
    assert _structured_kl_to_base(m, base, states, heads, masks).item() < 0.05

    # All structured architectures (flat, entity pointer, topk4/grid4,
    # residual) must support the exact-KL helper. The residual arch
    # needs its token encoders for pointer heads.
    from policy import (EntityPointerActorCritic,
                        ResidualEntityPointerActorCritic)
    for cls, kwargs in [
        (EntityPointerActorCritic, {}),
        (EntityPointerActorCritic, {'placement': 'topk4'}),
        (EntityPointerActorCritic, {'placement': 'grid4'}),
        (ResidualEntityPointerActorCritic, {}),
    ]:
        em = cls(state_dim=env.STRUCTURED_STATE_DIM_V6, hidden=16, **kwargs)
        eb = copy.deepcopy(em)
        est = torch.rand(4, env.STRUCTURED_STATE_DIM_V6)
        emask = torch.ones(4, env.STRUCTURED_HEAD_DIM)
        eh = torch.full((4, len(env.STRUCTURED_HEAD_NAMES)), -1,
                        dtype=torch.long)
        eh[:, 0] = env.ACTION_KINDS.index('wait')
        assert abs(_structured_kl_to_base(
            em, eb, est, eh, emask).item()) < 1e-7
    print('base-KL exact distribution + gradient direction: OK')


def test_value_clip_disabled_by_default():
    """PPO must not reuse the 0.2 policy ratio clip for raw returns."""
    import inspect
    import train_ppo
    sig = inspect.signature(train_ppo.ppo_update)
    assert sig.parameters['clip_value'].default is False
    assert sig.parameters['value_clip'].default is None  # resolved from --value-clip (1.0)

    try:
        import torch
    except ImportError:
        print('value clip defaults: OK (no torch)')
        return
    from policy import StructuredActorCritic
    torch.manual_seed(0)
    m = StructuredActorCritic(hidden=8)
    states = torch.rand(4, env.STRUCTURED_STATE_DIM)
    heads = torch.tensor([[1, -1, -1, -1, -1, -1, -1, -1, -1, -1]] * 4)
    masks = torch.ones(4, env.STRUCTURED_HEAD_DIM)
    lp, ent, v = m.evaluate(states, heads, masks)
    batch = {
        'states': states.numpy(), 'actions': np.zeros(4, dtype=np.int64),
        'old_logprobs': lp.detach().numpy(), 'old_values': np.zeros(4, dtype=np.float32),
        'masks': masks.numpy(), 'heads': heads.numpy(),
        'advantages': np.zeros(4, dtype=np.float32),
        # Deliberately far outside the old +/-0.2 clip.
        'returns': np.full(4, 8.0, dtype=np.float32),
    }
    opt = torch.optim.SGD(m.parameters(), lr=0.1)
    before = m.value_head.bias.detach().item()
    for _ in range(5):
        train_ppo.ppo_update(m, opt, batch, torch.device('cpu'), 0.2, 1, 4,
                             0.0, 1.0)
    after = m.value_head.bias.detach().item()
    assert abs(after - before) > 0.01, (before, after)
    print('value clip disabled by default + raw-return learning: OK')


def test_entity_unknown_roster_gets_zero_def():
    try:
        import torch
    except ImportError:
        print('entity unknown roster: SKIPPED (no torch)')
        return
    from policy import EntityPointerActorCritic
    m = EntityPointerActorCritic(hidden=8)
    state = torch.zeros(1, env.STRUCTURED_STATE_DIM_V6)
    # Slot 0 occupied, roster feature 0 = branch-only/unknown.
    from policy import _V6_TOWER_START, STRUCTURED_TOWER_SLOT_DIM
    off = _V6_TOWER_START
    state[0, off] = 1.0
    state[0, off + 1] = 0.0
    _, _, tokens = m._encode(state)
    # Compare against a normal tower with slot 1's definition.
    state2 = state.clone()
    state2[0, off + 1] = 1.0 / 8.0
    _, _, tokens2 = m._encode(state2)
    assert not torch.allclose(tokens['tower'], tokens2['tower'])
    print('entity unknown-roster zero def (no slot-0 collision): OK')


def test_distill_shared_soft_and_pt_checkpoint():
    try:
        import torch  # noqa: F401
    except ImportError:
        print('distill shared soft/.pt: SKIPPED (no torch)')
        return
    import subprocess
    with tempfile.TemporaryDirectory() as d:
        d = Path(d)
        rows = []
        for ep in range(2):
            for step in range(3):
                rows.append({
                    'episode': ep, 'step': step,
                    'state': [0.01 * (ep + 1)] * env.STRUCTURED_STATE_DIM_V8,
                    'heads': [env.ACTION_KINDS.index('wait')] + [-1] * 9,
                    'mask': [1] * env.STRUCTURED_HEAD_DIM,
                    'reward': 0.1, 'done': step == 2,
                })
        data = d / 'traj.jsonl'
        data.write_text('\n'.join(json.dumps(r) for r in rows) + '\n')
        out = d / 'policy.json'
        subprocess.run([
            sys.executable, str(Path(__file__).parent / 'distill_shared.py'),
            '--data', str(data), '--out', str(out), '--epochs', '1',
            '--batch', '4', '--val-every', '2', '--hidden', '16',
            '--pt-out', str(d / 'ckpt.pt'),
        ], check=True, capture_output=True)
        assert out.exists() and (d / 'ckpt.pt').exists()
        ckpt = torch.load(d / 'ckpt.pt', map_location='cpu', weights_only=False)
        assert ckpt['state_dim'] == env.STRUCTURED_STATE_DIM_V8
        assert 'policy_state' in ckpt and 'optimizer_state' in ckpt
        assert (d / 'ckpt.pt').stat().st_size > 0

        # Soft-target path: synthesize teacher distributions for the
        # same rows (kind one-hot + conditional build heads) and ensure
        # the trainer can consume them and export a checkpoint.
        for r in rows:
            kind = [0.0] * len(env.ACTION_KINDS)
            kind[env.ACTION_KINDS.index('wait')] = 1.0
            r['soft'] = {
                'kind': kind, 'tower': [0.0] * env.MAX_BUILD_SLOTS,
                'zone': [[0.0] * env.ZONE_DIM
                         for _ in range(env.MAX_BUILD_SLOTS)],
                'upgradeSlot': -1, 'branchSlot': -1,
            }
        data.write_text('\n'.join(json.dumps(r) for r in rows) + '\n')
        subprocess.run([
            sys.executable, str(Path(__file__).parent / 'distill_shared.py'),
            '--data', str(data), '--out', str(out), '--epochs', '1',
            '--batch', '4', '--val-every', '2', '--hidden', '16',
            '--soft', '--normalize-returns',
        ], check=True, capture_output=True)
        assert out.with_suffix('.pt').exists()
    print('distill_shared --pt-out + --soft + normalized returns: OK')

def test_full_soft_loss_real_shape():
    """The full 10-head soft loss must consume realistic recorded rows.

    Regression for the run_episode `--soft-targets` format: every
    argument head distribution plus conditional parent masks, including
    empty rows (no legal tower/zone/target) that need rectangular
    padding.
    """
    try:
        import torch
    except ImportError:
        print('full soft loss: SKIPPED (no torch)')
        return
    from policy import StructuredActorCritic
    from distill_structured import soft_tensors, soft_loss_full
    B = 4
    nH = len(env.STRUCTURED_HEAD_NAMES)
    state = [0.01] * env.STRUCTURED_STATE_DIM_V8
    mask = [1] * env.STRUCTURED_HEAD_DIM
    heads = [env.ACTION_KINDS.index('build'), 0, 0, -1, -1, -1, -1, -1, -1, -1]
    soft = {
        'kind': [0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 0.0],
        'buildTower': [1.0] + [0.0] * 7,
        'buildZone': [[1.0] + [0.0] * 11] + [[0.0] * 12] * 7,
        'upgradeTarget': [0.0] * 32,
        'branch': [[0.0] * 4] * 32,
        'sellTarget': [0.0] * 32,
        'send': [0.0] * 8,
        'frontierBuy': [0.0] * 2,
        'manageTarget': [0.0] * 8,
        'manageAction': [[0.0] * 3] * 8,
        'buildZoneMasks': [[1] * 12] + [[0] * 12] * 7,
        'branchMasks': [[0] * 4] * 32,
        'manageActionMasks': [[0] * 3] * 8,
    }
    rows = [{'state': state, 'mask': mask, 'heads': heads, 'soft': soft}
            for _ in range(B)]
    Q = soft_tensors([rows])
    assert Q['zone'].shape == (B, 8, 12), Q['zone'].shape
    assert Q['branch_masks'].shape == (B, 32, 4)
    m = StructuredActorCritic(state_dim=env.STRUCTURED_STATE_DIM_V8, hidden=16)
    feats, _ = m.trunk(torch.tensor([state] * B, dtype=torch.float32))
    loss = soft_loss_full(m, feats, Q)
    assert loss.shape == (B,) and torch.isfinite(loss).all()
    loss.mean().backward()
    # A build+tower+zone one-hot teacher must have finite NLL; the
    # build kind is legal under this mask, so the loss is < inf.
    assert float(loss.mean()) > 0
    print('full 10-head soft loss with conditional masks: OK')


def _entity_set_state(rng, n_build=4, n_tower=4, n_frontier=3):
    """Build a state-v9 token pack with active slots and a matching mask."""
    state = [0.0] * env.STRUCTURED_STATE_DIM_V9
    for k in range(env.STRUCTURED_V9_GLOBAL_DIM):
        state[env.STRUCTURED_V9_GLOBAL_START + k] = rng.random()
    builds = sorted(rng.sample(range(env.STRUCTURED_V9_BUILD_SLOTS), n_build))
    for slot in builds:
        off = env.STRUCTURED_V9_BUILD_START + slot * env.STRUCTURED_V9_BUILD_TOKEN_DIM
        state[off] = 1.0
        for k in range(1, env.STRUCTURED_V9_BUILD_TOKEN_DIM):
            state[off + k] = rng.random()
    towers = sorted(rng.sample(range(env.STRUCTURED_V9_TOWER_SLOTS), n_tower))
    for slot in towers:
        off = env.STRUCTURED_V9_TOWER_START + slot * env.STRUCTURED_V9_TOWER_TOKEN_DIM
        state[off] = 1.0
        for k in range(1, env.STRUCTURED_V9_TOWER_TOKEN_DIM):
            state[off + k] = rng.random()
    for slot in range(env.STRUCTURED_V9_ZONE_SLOTS):
        off = env.STRUCTURED_V9_ZONE_START + slot * env.STRUCTURED_V9_ZONE_TOKEN_DIM
        for k in range(env.STRUCTURED_V9_ZONE_TOKEN_DIM):
            state[off + k] = rng.random()
    frontiers = sorted(rng.sample(range(env.STRUCTURED_V9_FRONTIER_SLOTS), n_frontier))
    for slot in frontiers:
        off = env.STRUCTURED_V9_FRONTIER_START + slot * env.STRUCTURED_V9_FRONTIER_TOKEN_DIM
        state[off] = 1.0
        for k in range(1, env.STRUCTURED_V9_FRONTIER_TOKEN_DIM):
            state[off + k] = rng.random()
    return state, {'build': builds, 'tower': towers, 'frontier': frontiers}


def _entity_set_swap(state, group, a, b):
    """Return a copy of state with two slot tokens of `group` swapped."""
    starts = {
        'build': (env.STRUCTURED_V9_BUILD_START, env.STRUCTURED_V9_BUILD_TOKEN_DIM),
        'tower': (env.STRUCTURED_V9_TOWER_START, env.STRUCTURED_V9_TOWER_TOKEN_DIM),
        'zone': (env.STRUCTURED_V9_ZONE_START, env.STRUCTURED_V9_ZONE_TOKEN_DIM),
        'frontier': (env.STRUCTURED_V9_FRONTIER_START,
                     env.STRUCTURED_V9_FRONTIER_TOKEN_DIM),
    }
    start, width = starts[group]
    out = list(state)
    oa, ob = start + a * width, start + b * width
    out[oa:oa + width], out[ob:ob + width] = (
        state[ob:ob + width], state[oa:oa + width])
    return out


def test_entity_set_policy():
    try:
        import torch
        import train_ppo
    except ImportError:
        print('entity_set_v2 policy: SKIPPED (no torch)')
        return
    import random
    from policy import EntitySetActorCritic, HEAD_OFFSETS, load_any_policy
    from distill_structured import soft_loss, soft_loss_full, soft_tensors
    torch.manual_seed(0)
    m = EntitySetActorCritic()
    with torch.no_grad():
        for n, p in m.named_parameters():
            p.normal_(0, 0.1)
    rng = random.Random(5)
    states = torch.stack([torch.tensor(_entity_set_state(rng)[0])
                          for _ in range(len(env.ACTION_KINDS))])
    states = states.float()
    names = list(env.STRUCTURED_HEAD_NAMES)
    B = states.shape[0]
    masks = torch.zeros(B, env.STRUCTURED_HEAD_DIM)
    heads = torch.full((B, len(names)), -1, dtype=torch.long)
    for b, kind in enumerate(env.ACTION_KINDS):
        k = env.ACTION_KINDS.index(kind)
        heads[b, 0] = k
        mp = masks[b]
        lo, hi = HEAD_OFFSETS['kind']
        mp[lo + k] = 1
        if kind == 'build':
            lo, hi = HEAD_OFFSETS['buildTower']
            mp[lo:hi] = 1
            heads[b, names.index('buildTower')] = 1
            lo, hi = HEAD_OFFSETS['buildZone']
            mp[lo:hi] = 1
            heads[b, names.index('buildZone')] = 2
        elif kind == 'upgrade':
            lo, hi = HEAD_OFFSETS['upgradeTarget']
            mp[lo:hi] = 1
            heads[b, names.index('upgradeTarget')] = 1
            lo, hi = HEAD_OFFSETS['branch']
            mp[lo:hi] = 1
            heads[b, names.index('branch')] = 0
        elif kind in ('sell', 'send', 'frontierBuy'):
            h = {'sell': 'sellTarget', 'send': 'send',
                 'frontierBuy': 'frontierBuy'}[kind]
            lo, hi = HEAD_OFFSETS[h]
            mp[lo:hi] = 1
            heads[b, names.index(h)] = 0
        elif kind == 'frontierManage':
            for h, idx in (('manageTarget', 0), ('manageAction', 1)):
                lo, hi = HEAD_OFFSETS[h]
                mp[lo:hi] = 1
                heads[b, names.index(h)] = idx
    lp, ent, v = m.evaluate(states, heads, masks)
    assert lp.shape == (B,) and ent.shape == (B,) and v.shape == (B,)
    assert torch.isfinite(lp).all() and torch.isfinite(v).all()

    with tempfile.TemporaryDirectory() as d:
        path = Path(d) / 'entity_set.json'
        m.export_json(path)
        data = json.loads(path.read_text())
        assert data['arch'] == 'entity_set_v2'
        assert data['structured_state_version'] == 9
        assert data['state_dim'] == env.STRUCTURED_STATE_DIM_V9
        assert data['hidden'] == [128, 128]
        assert data['critic_hidden'] == [64, 64]
        assert data['value_bins'] == 41
        assert data['value_symlog_min'] == -10
        assert data['value_symlog_max'] == 10
        assert path.stat().st_size < 5_000_000, path.stat().st_size
        m2 = load_any_policy(path)
        assert isinstance(m2, EntitySetActorCritic)
        lp2, _, v2 = m2.evaluate(states, heads, masks)
        assert torch.allclose(lp, lp2, atol=1e-4)
        assert torch.allclose(v, v2, atol=1e-3)

    # Exact masked KL helper and PPO update with entity-set tokens.
    base = EntitySetActorCritic()
    with torch.no_grad():
        for p in base.parameters():
            p.normal_(0, 0.1)
    kl = train_ppo._structured_kl_to_base(m, base, states, heads, masks)
    assert torch.isfinite(kl) and kl.item() >= -1e-5, kl
    batch = {
        'states': states.numpy(), 'heads': heads.numpy(),
        'actions': np.zeros(B, dtype=np.int64),
        'old_logprobs': lp.detach().numpy(), 'old_values': v.detach().numpy(),
        'masks': masks.numpy(),
        'advantages': np.linspace(-1, 1, B).astype(np.float32),
        'returns': np.ones(B, dtype=np.float32),
    }
    stats = train_ppo.ppo_update(
        m, torch.optim.Adam(m.parameters(), lr=1e-3), batch,
        torch.device('cpu'), 0.2, 1, 4, 0.01, 0.5,
        base_policy=base, base_kl_coef=0.1)
    assert all(np.isfinite(x) for x in stats.values()), stats

    # soft_loss (per-row expected joint NLL) and soft_loss_full with tokens.
    feats, _, tokens = m._encode(states)
    q = {
        'kind': torch.zeros(B, len(env.ACTION_KINDS)),
        'tower': torch.zeros(B, env.STRUCTURED_ACTION_HEADS['buildTower']),
        'zone': torch.zeros(B, env.STRUCTURED_ACTION_HEADS['buildTower'],
                            env.STRUCTURED_ACTION_HEADS['buildZone']),
        'up': torch.full((B,), -1, dtype=torch.long),
        'branch': torch.full((B,), -1, dtype=torch.long),
    }
    q['kind'][:, env.ACTION_KINDS.index('wait')] = 1.0
    kind_mask_full = masks.clone()
    lo, hi = HEAD_OFFSETS['kind']
    kind_mask_full[:, lo:hi] = 1
    sl = soft_loss(m, feats, kind_mask_full, q, tokens=tokens)
    assert sl.shape == (B,) and torch.isfinite(sl).all()
    wait_heads = heads.clone()
    wait_heads[:, 0] = env.ACTION_KINDS.index('wait')
    assert torch.allclose(sl, -m.evaluate(states, wait_heads, kind_mask_full)[0],
                          atol=1e-4)

    soft = {
        'kind': [0.0] * len(env.ACTION_KINDS),
        'buildTower': [1.0] + [0.0] * 7,
        'buildZone': [[1.0] + [0.0] * 11] + [[0.0] * 12] * 7,
        'upgradeTarget': [0.0] * 32,
        'branch': [[0.0] * 4] * 32,
        'sellTarget': [0.0] * 32,
        'send': [0.0] * 8,
        'frontierBuy': [0.0] * 2,
        'manageTarget': [0.0] * 8,
        'manageAction': [[0.0] * 3] * 8,
        'buildZoneMasks': [[1] * 12] + [[0] * 12] * 7,
        'branchMasks': [[0] * 4] * 32,
        'manageActionMasks': [[0] * 3] * 8,
    }
    soft['kind'][env.ACTION_KINDS.index('wait')] = 1.0
    rows = [{'state': states[0].tolist(), 'mask': masks[0].tolist(),
             'heads': heads[0].tolist(), 'soft': soft} for _ in range(2)]
    Q = soft_tensors([rows])
    tok2 = {k: v[:2] for k, v in tokens.items()}
    sl_full = soft_loss_full(m, feats[:2], {k: v[:2] for k, v in Q.items()},
                             tokens=tok2)
    assert sl_full.shape == (2,) and torch.isfinite(sl_full).all()
    sl_full.mean().backward()
    print('entity_set_v2 policy export/load/KL/PPO/soft: OK')


def test_entity_set_soft_loss_full_all_kinds():
    try:
        import torch
    except ImportError:
        print('entity_set_v2 full soft loss: SKIPPED (no torch)')
        return
    import random
    from policy import EntitySetActorCritic
    from distill_structured import soft_loss_full, soft_tensors
    torch.manual_seed(17)
    m = EntitySetActorCritic().eval()
    with torch.no_grad():
        for p in m.parameters():
            p.normal_(0, 0.1)
    rng = random.Random(21)
    names = list(env.STRUCTURED_HEAD_NAMES)
    all_mask = [1] * env.STRUCTURED_HEAD_DIM
    states, heads_rows, soft_rows = [], [], []
    for kind_i, kind in enumerate(env.ACTION_KINDS):
        state, active = _entity_set_state(rng, n_build=4, n_tower=4, n_frontier=3)
        states.append(state)
        heads = [-1] * len(names)
        heads[0] = kind_i
        soft = {
            'kind': [0.0] * len(env.ACTION_KINDS),
            'buildTower': [0.0] * env.STRUCTURED_ACTION_HEADS['buildTower'],
            'buildZone': [[0.0] * env.STRUCTURED_ACTION_HEADS['buildZone']
                          for _ in range(env.STRUCTURED_ACTION_HEADS['buildTower'])],
            'upgradeTarget': [0.0] * env.STRUCTURED_ACTION_HEADS['upgradeTarget'],
            'branch': [[0.0] * env.STRUCTURED_ACTION_HEADS['branch']
                       for _ in range(env.STRUCTURED_ACTION_HEADS['upgradeTarget'])],
            'sellTarget': [0.0] * env.STRUCTURED_ACTION_HEADS['sellTarget'],
            'send': [0.0] * env.STRUCTURED_ACTION_HEADS['send'],
            'frontierBuy': [0.0] * env.STRUCTURED_ACTION_HEADS['frontierBuy'],
            'manageTarget': [0.0] * env.STRUCTURED_ACTION_HEADS['manageTarget'],
            'manageAction': [[0.0] * env.STRUCTURED_ACTION_HEADS['manageAction']
                             for _ in range(env.STRUCTURED_ACTION_HEADS['manageTarget'])],
            'buildZoneMasks': [[1] * env.STRUCTURED_ACTION_HEADS['buildZone']
                               for _ in range(env.STRUCTURED_ACTION_HEADS['buildTower'])],
            'branchMasks': [[1] * env.STRUCTURED_ACTION_HEADS['branch']
                            for _ in range(env.STRUCTURED_ACTION_HEADS['upgradeTarget'])],
            'manageActionMasks': [[1] * env.STRUCTURED_ACTION_HEADS['manageAction']
                                  for _ in range(env.STRUCTURED_ACTION_HEADS['manageTarget'])],
        }
        soft['kind'][kind_i] = 1.0
        if kind == 'build':
            t_slot, z_slot = active['build'][1], 3
            soft['buildTower'][t_slot] = 1.0
            soft['buildZone'][t_slot][z_slot] = 1.0
            heads[names.index('buildTower')] = t_slot
            heads[names.index('buildZone')] = z_slot
        elif kind == 'upgrade':
            t_slot, br = active['tower'][1], 2
            soft['upgradeTarget'][t_slot] = 1.0
            soft['branch'][t_slot][br] = 1.0
            heads[names.index('upgradeTarget')] = t_slot
            heads[names.index('branch')] = br
        elif kind == 'sell':
            t_slot = active['tower'][2]
            soft['sellTarget'][t_slot] = 1.0
            heads[names.index('sellTarget')] = t_slot
        elif kind == 'send':
            s_slot = 5
            soft['send'][s_slot] = 1.0
            heads[names.index('send')] = s_slot
        elif kind == 'frontierBuy':
            f_slot = 1
            soft['frontierBuy'][f_slot] = 1.0
            heads[names.index('frontierBuy')] = f_slot
        elif kind == 'frontierManage':
            f_slot, action = active['frontier'][1], 2
            soft['manageTarget'][f_slot] = 1.0
            soft['manageAction'][f_slot][action] = 1.0
            heads[names.index('manageTarget')] = f_slot
            heads[names.index('manageAction')] = action
        heads_rows.append(heads)
        soft_rows.append({'state': state, 'mask': all_mask, 'heads': heads,
                          'soft': soft})
    states_t = torch.tensor(states, dtype=torch.float32)
    heads_t = torch.tensor(heads_rows, dtype=torch.long)
    masks_t = torch.ones(len(states), env.STRUCTURED_HEAD_DIM)
    Q = soft_tensors([soft_rows])
    feats, _, tokens = m._encode(states_t)
    sl = soft_loss_full(m, feats, Q, tokens=tokens)
    assert sl.shape == (len(states),) and torch.isfinite(sl).all()
    ref, _, _ = m.evaluate(states_t, heads_t, masks_t)
    assert torch.allclose(sl, -ref, atol=1e-4), (sl + ref).abs().max().item()
    sl.mean().backward()
    print('entity_set_v2 full soft loss (all kinds): OK')


def test_entity_set_permutation_equivariance():
    try:
        import torch
    except ImportError:
        print('entity_set_v2 permutation equivariance: SKIPPED (no torch)')
        return
    import random
    from policy import EntitySetActorCritic
    torch.manual_seed(3)
    m = EntitySetActorCritic().double().eval()
    with torch.no_grad():
        for p in m.parameters():
            p.normal_(0, 0.05)
    rng = random.Random(9)
    state, active = _entity_set_state(rng, n_build=5, n_tower=5, n_frontier=4)

    def run(s):
        with torch.no_grad():
            feats, val, tok = m._encode(torch.tensor([s], dtype=torch.double))
            logs = {}
            for h in ('kind', 'buildTower', 'buildZone', 'upgradeTarget',
                      'branch', 'sellTarget', 'send', 'frontierBuy',
                      'manageTarget', 'manageAction'):
                if h == 'buildZone':
                    p = m._gather_token(tok, 'build', torch.tensor([0], dtype=torch.long),
                                        env.STRUCTURED_V9_BUILD_SLOTS)
                    q = torch.tanh(m.build_zone_query(
                        torch.cat([tok['global'], p], dim=-1)))
                    logs[h] = (torch.einsum('bd,bnd->bn', q, tok['zone']) / (128 ** 0.5))[0]
                elif h in ('buildTower', 'upgradeTarget', 'sellTarget', 'manageTarget'):
                    group = {'buildTower': 'build', 'upgradeTarget': 'tower',
                             'sellTarget': 'tower', 'manageTarget': 'frontier'}[h]
                    lin = {'buildTower': m.head_build_tower,
                           'upgradeTarget': m.head_upgrade_target,
                           'sellTarget': m.head_sell_target,
                           'manageTarget': m.head_manage_target}[h]
                    q = torch.tanh(lin(tok['global']))
                    logs[h] = (torch.einsum('bd,bnd->bn', q, tok[group]) / (128 ** 0.5))[0]
                elif h in ('branch', 'send', 'frontierBuy', 'manageAction'):
                    if h == 'branch':
                        p = m._gather_token(tok, 'tower', torch.tensor([0], dtype=torch.long),
                                            env.STRUCTURED_V9_TOWER_SLOTS)
                    elif h == 'manageAction':
                        p = m._gather_token(tok, 'frontier', torch.tensor([0], dtype=torch.long),
                                            env.STRUCTURED_V9_FRONTIER_SLOTS)
                    else:
                        p = torch.zeros_like(tok['global'])
                    lin = {'branch': m.head_branch, 'send': m.head_send,
                           'frontierBuy': m.head_frontier_buy,
                           'manageAction': m.head_manage_action}[h]
                    logs[h] = lin(torch.cat([tok['global'], p], dim=-1))[0]
                else:
                    logs[h] = m.head_logits('kind', feats, tokens=tok)[0]
            logs['_val'] = val[0]
            logs['_buildTok'] = tok['build'][0].clone()
            logs['_towerTok'] = tok['tower'][0].clone()
            logs['_zoneTok'] = tok['zone'][0].clone()
            logs['_frontierTok'] = tok['frontier'][0].clone()
            return logs

    orig = run(state)
    atol = 1e-5

    def check_swap(group, a, b, perm_head, other_heads, token_key):
        s2 = _entity_set_swap(state, group, a, b)
        got = run(s2)
        # Value and kind invariant under within-group token permutation.
        assert torch.allclose(orig['_val'], got['_val'], rtol=0, atol=atol)
        assert torch.allclose(orig['kind'], got['kind'], rtol=0, atol=atol)
        # Token representations permute within the group.
        tok = orig[token_key].clone()
        tok[a], tok[b] = orig[token_key][b].clone(), orig[token_key][a].clone()
        assert torch.allclose(got[token_key], tok, rtol=0, atol=atol)
        # The pointer head logits at the swapped slots exchange.
        expect = orig[perm_head].clone()
        expect[a], expect[b] = orig[perm_head][b].clone(), orig[perm_head][a].clone()
        assert torch.allclose(got[perm_head], expect, rtol=0, atol=atol), perm_head
        # The conditioned parent-swap checks below use explicit parent indices.
        for h in other_heads:
            assert torch.allclose(orig[h], got[h], rtol=0, atol=atol), h

    # Build slot swap: buildTower logits permute; buildZone parent check.
    b0, b1 = active['build'][0], active['build'][1]
    check_swap('build', b0, b1, 'buildTower', ['upgradeTarget', 'sellTarget',
                                                'manageTarget', 'send',
                                                'frontierBuy'], '_buildTok')
    s2 = _entity_set_swap(state, 'build', b0, b1)
    with torch.no_grad():
        f1, _, t1 = m._encode(torch.tensor([state], dtype=torch.double))
        f2, _, t2 = m._encode(torch.tensor([s2], dtype=torch.double))
        idx0 = torch.tensor([0], dtype=torch.long)
        p1 = m._gather_token(t1, 'build', idx0, env.STRUCTURED_V9_BUILD_SLOTS)
        # parent token at b0 in original is at b1 in swapped; gather idx
        p2 = t2['build'][:, b1]
        q1 = torch.tanh(m.build_zone_query(torch.cat([t1['global'], p1], dim=-1)))
        q2 = torch.tanh(m.build_zone_query(torch.cat([t2['global'], p2], dim=-1)))
        assert torch.allclose(q1, q2, rtol=0, atol=atol)
        bz1 = m.head_logits('buildZone', f1, torch.tensor([b0]), t1)
        bz2 = m.head_logits('buildZone', f2, torch.tensor([b1]), t2)
        assert torch.allclose(bz1, bz2, rtol=0, atol=atol)

    # Tower slot swap: upgradeTarget/sellTarget permute; branch conditioned
    # on swapped target token is invariant.
    t0, t1_ = active['tower'][0], active['tower'][1]
    check_swap('tower', t0, t1_, 'upgradeTarget', ['buildTower', 'manageTarget',
                                                   'send', 'frontierBuy'], '_towerTok')
    s3 = _entity_set_swap(state, 'tower', t0, t1_)
    got3 = run(s3)
    expect_sell = orig['sellTarget'].clone()
    expect_sell[t0], expect_sell[t1_] = orig['sellTarget'][t1_].clone(), orig['sellTarget'][t0].clone()
    assert torch.allclose(got3['sellTarget'], expect_sell, rtol=0, atol=atol)
    with torch.no_grad():
        feat1, _, tt1 = m._encode(torch.tensor([state], dtype=torch.double))
        feat2, _, tt2 = m._encode(torch.tensor([s3], dtype=torch.double))
        br1 = m.head_logits('branch', feat1, torch.tensor([t0]), tt1)
        br2 = m.head_logits('branch', feat2, torch.tensor([t1_]), tt2)
        assert torch.allclose(br1, br2, rtol=0, atol=atol)
    # Zone swap: buildZone permutes.
    z0, z1 = 0, 5
    check_swap('zone', z0, z1, 'buildZone', ['buildTower', 'upgradeTarget',
                                              'sellTarget', 'manageTarget'], '_zoneTok')
    # Frontier swap: manageTarget permutes; manageAction conditioned on
    # the swapped frontier parent token is invariant.
    f0, f1 = active['frontier'][0], active['frontier'][1]
    check_swap('frontier', f0, f1, 'manageTarget', ['buildTower',
                                                     'upgradeTarget', 'sellTarget'],
               '_frontierTok')
    s4 = _entity_set_swap(state, 'frontier', f0, f1)
    with torch.no_grad():
        feat1, _, tt1 = m._encode(torch.tensor([state], dtype=torch.double))
        feat2, _, tt2 = m._encode(torch.tensor([s4], dtype=torch.double))
        ma1 = m.head_logits('manageAction', feat1, torch.tensor([f0]), tt1)
        ma2 = m.head_logits('manageAction', feat2, torch.tensor([f1]), tt2)
        assert torch.allclose(ma1, ma2, rtol=0, atol=atol)
    print('entity_set_v2 permutation equivariance: OK')


def test_dagger_vectorised_loss():
    """train_dagger.soft_nll == soft_loss_full, for random legal teachers."""
    import torch
    from collect_dagger import SOFT, SOFT_MASKS
    from distill_structured import soft_loss_full
    from env import STRUCTURED_HEAD_DIM, STRUCTURED_STATE_DIM_V9
    from policy import HEAD_OFFSETS, EntitySetActorCritic
    from train_dagger import all_head_logits, soft_nll
    torch.manual_seed(0)
    n = 16
    b = {'state': torch.rand(n, STRUCTURED_STATE_DIM_V9),
         'mask': (torch.rand(n, STRUCTURED_HEAD_DIM) > 0.4).long()}
    seg = lambda h: b['mask'][:, HEAD_OFFSETS[h][0]:HEAD_OFFSETS[h][1]]
    for h in HEAD_OFFSETS:
        seg(h)[:, 0] = 1
    for k, shape in SOFT_MASKS.items():
        b['m_' + k] = (torch.rand(n, *shape) > 0.4).long()
        b['m_' + k][..., 0] = 1
    child = {'buildZone': 'buildZoneMasks', 'branch': 'branchMasks',
             'manageAction': 'manageActionMasks'}
    for k, shape in SOFT.items():
        m = b['m_' + child[k]] if k in child else seg(k)
        q = torch.rand(n, *shape) * m
        b['q_' + k] = q / q.sum(-1, keepdim=True)
    q = {'kind': b['q_kind'], 'tower': b['q_buildTower'], 'zone': b['q_buildZone'],
         'upgrade_target': b['q_upgradeTarget'], 'upgrade_branch': b['q_branch'],
         'sell': b['q_sellTarget'], 'send': b['q_send'], 'frontier_buy': b['q_frontierBuy'],
         'manage_target': b['q_manageTarget'], 'manage_action': b['q_manageAction'],
         'zone_masks': b['m_buildZoneMasks'], 'branch_masks': b['m_branchMasks'],
         'manage_action_masks': b['m_manageActionMasks'], 'kind_mask': seg('kind'),
         'tower_mask': seg('buildTower'), 'up_mask': seg('upgradeTarget'),
         'sell_mask': seg('sellTarget'), 'send_mask': seg('send'),
         'frontier_buy_mask': seg('frontierBuy'), 'manage_target_mask': seg('manageTarget')}
    policy = EntitySetActorCritic()
    with torch.no_grad():
        feats, _, tok = policy._encode(b['state'])
        ref = soft_loss_full(policy, feats, q, tokens=tok)
        got = soft_nll(all_head_logits(policy, b['state']), b)
    assert torch.allclose(ref, got, atol=1e-4), (ref - got).abs().max()
    print('train_dagger vectorised soft loss: OK')


if __name__ == '__main__':
    test_soft_distillation_loss()
    test_structured_contract_constants()
    test_board_potential_shaping()
    test_gae_hand_computed()
    test_gae_mid_episode_done()
    test_gae_per_wave()
    test_load_trajectories()
    test_bc_state_reconstruction()
    test_policy_forward_mask_export()
    test_decoupled_res_policy()
    test_init_from_scorer_shape_mismatch()
    test_split_work_map_distribution()
    test_per_faction_action_and_state_dims()
    test_entity_pointer_policy()
    test_entity_pointer_grid4_policy()
    test_residual_entity_pointer_policy()
    test_structured_policy()
    test_gae_truncation_bootstrap()
    test_potential_shaping_truncation_and_wave_gamma()
    test_grouped_advantage_normalization()
    test_base_kl_exact_and_gradient_direction()
    test_value_clip_disabled_by_default()
    test_entity_unknown_roster_gets_zero_def()
    test_distill_shared_soft_and_pt_checkpoint()
    test_full_soft_loss_real_shape()
    test_entity_set_policy()
    test_entity_set_soft_loss_full_all_kinds()
    test_entity_set_permutation_equivariance()
    test_dagger_vectorised_loss()
    print('ALL TESTS DONE')
