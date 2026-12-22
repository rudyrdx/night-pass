/**
 * Where paint lies and where wheels run. A copy of ROAD_MARKINGS and
 * RUT_OFFSETS of the track module, kept here so the road can be worked on
 * while the track is being rebuilt; markings.test.ts fails if they drift apart.
 */
export const ROAD_MARKINGS = {
  /** Edge lines, in units of road width from each paved edge. */
  edgeOuter: 0.02,
  edgeInner: 0.036,
  /** Half width of the dashed centre line, units of road width. */
  centreHalf: 0.008,
  /** Painted while (s mod period) < dash, metres. */
  centrePeriod: 9,
  centreDash: 4,
  /** Start/finish band: from startS for this many metres. */
  startBand: 0.5,
} as const;

/** Distance of the wheel tracks from the centreline, metres. Used only when the track supplies no colours. */
export const RUT_OFFSETS = [1.1, 2.55] as const;
