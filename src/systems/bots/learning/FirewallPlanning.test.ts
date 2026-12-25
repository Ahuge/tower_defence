import { describe, it, expect } from 'vitest';
import {
  beamPathCoverage, firewallCandidateCoverage, firewallLayoutValue,
  pairFirewalls, DEFAULT_FIREWALL_SPEC,
} from './FirewallPlanning';

function path(points: [number, number][]) {
  return points.map(([col, row]) => ({ col, row }));
}

describe('firewall beam planning', () => {
  it('pairs firewalls greedily within link range and leaves extras unpaired', () => {
    const pts = [
      { col: 1, row: 5 }, { col: 8, row: 5 },
      { col: 20, row: 5 },
    ];
    const p = pairFirewalls(pts, 8);
    expect(p.pairs).toHaveLength(1);
    expect(p.pairs[0]).toEqual([{ col: 1, row: 5 }, { col: 8, row: 5 }]);
    expect(p.unpaired).toEqual([{ col: 20, row: 5 }]);
  });

  it('counts path exposure for a beam across a lane', () => {
    // Path running along row 5: beam from (1,5) to (7,5) overlaps it.
    const lane = [path(Array.from({ length: 11 }, (_, c) => [c, 5]))];
    const along = beamPathCoverage({ col: 1, row: 5 }, { col: 7, row: 5 }, lane);
    expect(along).toBeGreaterThan(4);
    // Path running down col 4: the same beam crosses at (4,5).
    const cross = [path(Array.from({ length: 11 }, (_, r) => [4, r]))];
    const crossCov = beamPathCoverage({ col: 1, row: 5 }, { col: 7, row: 5 }, cross);
    expect(crossCov).toBeGreaterThan(0);
    expect(crossCov).toBeLessThan(3);
    // A path far from the beam has no exposure.
    const far = [path(Array.from({ length: 11 }, (_, c) => [c, 20]))];
    expect(beamPathCoverage({ col: 1, row: 5 }, { col: 7, row: 5 }, far)).toBe(0);
  });

  it('scores the marginal pair coverage of adding a firewall', () => {
    const lane = [path(Array.from({ length: 11 }, (_, c) => [c, 5]))];
    const existing = [{ col: 1, row: 5 }];
    const near = firewallCandidateCoverage(existing, { col: 7, row: 5 }, DEFAULT_FIREWALL_SPEC, lane);
    expect(near.partner).toEqual({ col: 1, row: 5 });
    expect(near.coverage).toBeGreaterThan(4);
    const far = firewallCandidateCoverage(existing, { col: 30, row: 20 }, DEFAULT_FIREWALL_SPEC, lane);
    expect(far.partner).toBeNull();
    expect(far.coverage).toBe(0);
  });

  it('summarises a linked layout for state/potential features', () => {
    const lane = [path(Array.from({ length: 11 }, (_, c) => [c, 5]))];
    const val = firewallLayoutValue(
      [{ col: 1, row: 5 }, { col: 7, row: 5 }, { col: 20, row: 20 }],
      DEFAULT_FIREWALL_SPEC, lane,
    );
    expect(val.pairs).toBe(1);
    expect(val.unpaired).toBe(1);
    expect(val.coverage).toBeGreaterThan(4);
    expect(val.dps).toBe(35);
  });
});
