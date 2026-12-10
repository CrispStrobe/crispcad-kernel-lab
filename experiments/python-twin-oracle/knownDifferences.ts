// SPDX-License-Identifier: MIT
// Twins whose builds differ by more than the oracle's 1e-6, each explained in README.md
// ("Remaining differences"). `bound` is the largest |relative volume|, |relative area| and
// box difference (mm) between our native build and build123d over every variant, with some
// headroom; the opt-in test fails when a twin exceeds it, so a known difference cannot
// quietly grow. None of them is a modelling difference: the two programs describe the same
// solid and the kernels compute it differently.
export interface KnownDifference { reason: string; bound: { volume: number; area: number; box: number } }

const OCCT_CYLINDER_HOLE =
  'A cylinder pierced by a perpendicular cylinder. OpenCASCADE (build123d and our occt build alike) '
  + 'is off the analytic volume by 1e-6 to 7e-5 depending on construction; smlib-native is within 6e-10.';

export const KNOWN_DIFFERENCES: Record<string, KnownDifference> = {
  'standard-components/shaft-collar': { reason: OCCT_CYLINDER_HOLE, bound: { volume: 1e-4, area: 3e-5, box: 1e-6 } },
  'standard-components/shaft-coupling': { reason: OCCT_CYLINDER_HOLE, bound: { volume: 5e-5, area: 2e-5, box: 1e-6 } },
  'standard-components/clevis-pin': { reason: OCCT_CYLINDER_HOLE, bound: { volume: 3e-6, area: 3e-6, box: 1e-6 } },
  'standard-components/beam-coupling': {
    reason: 'Helical slot: build123d sweeps a Frenet helix, smlib-native lofts 48 sections per turn, '
      + 'occt sweeps along a fitted spine; three approximations of the same helix.',
    bound: { volume: 5e-5, area: 5e-5, box: 1e-6 },
  },
};
