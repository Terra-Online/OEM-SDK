import type { OEMRegion } from '@opendfieldmap/core';
import { describe, expect, it, vi } from 'vitest';

type Coverage = Record<string, OEMRegion['coverage']>;
type Snapshot = { regions: Coverage };
const { validateAtlosCoverage } = await vi.importActual<{
  validateAtlosCoverage(
    standard: Coverage,
    satellite: Coverage,
    standardSnapshot: Snapshot,
    satelliteSnapshot: Snapshot,
  ): void;
}>('../scripts/atlos-coverage.mjs');

const main = { 0: [1, 2] };
const upper = { 2: [3, 3] };
const sparse = { '-4': [-5, -3, 0, 1] };
const standard = { Weekraid_1: { 1: { L1: upper, M: main } }, Wuling: { 2: { B1: main } } };
const satellite = { Wuling: { 3: { M: sparse } } };
const standardSnapshot = {
  version: 1,
  regions: { Wuling: { 2: { _b1: main } }, Weekraid_1: { 1: { '': main, _l1: upper } } },
};
const satelliteSnapshot = { regions: { Wuling: { 3: { '': sparse } } } };
const check = (clips: Coverage, imagery: Coverage) =>
  validateAtlosCoverage(clips, imagery, standardSnapshot, satelliteSnapshot);

describe('Atlos tile coverage', () => {
  it('matches floor suffixes and independent source regions regardless of key order or metadata', () => {
    check(standard, satellite);
    validateAtlosCoverage(standard, satellite, standardSnapshot, {
      regions: { Wuling: { 3: { light: sparse, night: main } } },
    });
  });

  it('rejects a missing standard floor or an absent satellite region', () => {
    const missingFloor = { ...standard, Weekraid_1: { 1: { M: main } } };
    expect(() => check(missingFloor, satellite)).toThrow(/Missing standard.*Weekraid_1.*L1/);
    expect(() => check(standard, {})).toThrow(/Missing satellite.*Wuling/);
  });

  it('detects a shifted range with the same tile count and an extra tile inside a gap', () => {
    const checkRow = (ranges: number[]) => check(standard, { Wuling: { 3: { M: { '-4': ranges } } } });
    expect(() => checkRow([-4, -2, 0, 1])).toThrow(/Missing satellite.*Wuling.*y=-4 x=-5/);
    expect(() => checkRow([-5, -2, 0, 1])).toThrow(/Unexpected satellite.*Wuling.*y=-4 x=-2/);
  });
});
