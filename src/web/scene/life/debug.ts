// For the development page's pictures: how long the floor has been lived in, and where to look.
export const lifeDebug: {
  /** Seconds to play before the first picture. */
  at?: number;
  /** Look at the busiest spot, or from close by at a walker: from this far, turned and raised so. */
  watch?: { distance: number; azimuth: number; elevation: number; height?: number };
  /** Look for the busiest spot among these roles or places only. */
  of?: string;
} = {};
