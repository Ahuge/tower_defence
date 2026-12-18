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
    print('ALL TESTS DONE')
