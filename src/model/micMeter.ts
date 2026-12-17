/**
 * The microphone meter's arithmetic: dBFS to segments, the smoothing of the bar and the
 * peak-hold tick. Pure functions; `components/MicLevel.vue` drives them with a clock.
 */

/** Number of segments of the bar. */
export const SEGMENTS = 16
/** The bar's empty end: this level and below show nothing. */
export const SCALE_MIN_DBFS = -60
/** The bar's full end. */
export const SCALE_MAX_DBFS = 0
/** Below this the signal is room noise: grey segments. */
export const NOISE_FLOOR_DBFS = -50
/** Above this the signal is close to clipping: amber segments. */
export const CLIPPING_DBFS = -6
/** `vad_probability` from which Zuruf's voice activity detection counts as speech. */
export const SPEECH_PROBABILITY = 0.5
/** Time constant of the slow release; the attack is immediate. */
export const RELEASE_MS = 300
/** The peak tick stays this long before it drops to the current peak. */
export const PEAK_HOLD_MS = 1000

export type Zone = "noise" | "speech" | "clip"

export interface PeakHold {
  dbfs: number
  /** Timestamp (ms) at which the tick was set. */
  since: number
}

function clamp(dbfs: number): number {
  return Math.min(SCALE_MAX_DBFS, Math.max(SCALE_MIN_DBFS, dbfs))
}

/** Position on the bar, 0 (empty) to 1 (full scale). */
export function levelFraction(dbfs: number): number {
  return (clamp(dbfs) - SCALE_MIN_DBFS) / (SCALE_MAX_DBFS - SCALE_MIN_DBFS)
}

/** How many segments light for a level (0 to `SEGMENTS`). */
export function litSegments(dbfs: number): number {
  return Math.round(levelFraction(dbfs) * SEGMENTS)
}

/** Index (0-based) of the segment a peak falls on, or -1 below the first segment. */
export function peakSegment(dbfs: number): number {
  return Math.min(SEGMENTS, Math.ceil(levelFraction(dbfs) * SEGMENTS)) - 1
}

/** The zone of a segment, by the level at its centre. */
export function segmentZone(index: number): Zone {
  const centre = SCALE_MIN_DBFS + ((index + 0.5) * (SCALE_MAX_DBFS - SCALE_MIN_DBFS)) / SEGMENTS
  if (centre < NOISE_FLOOR_DBFS) return "noise"
  if (centre > CLIPPING_DBFS) return "clip"
  return "speech"
}

/** Fast attack, slow release: rises at once, falls exponentially with `RELEASE_MS`. */
export function smoothLevel(shown: number, measured: number, elapsedMs: number, releaseMs: number = RELEASE_MS): number {
  if (measured >= shown || releaseMs <= 0) return measured
  const keep = Math.exp(-Math.max(0, elapsedMs) / releaseMs)
  return measured + (shown - measured) * keep
}

/** The peak tick: a higher peak replaces it; after `PEAK_HOLD_MS` it falls to the current peak. */
export function holdPeak(held: PeakHold | null, peakDbfs: number, now: number): PeakHold {
  if (held === null || peakDbfs >= held.dbfs || now - held.since >= PEAK_HOLD_MS) return { dbfs: peakDbfs, since: now }
  return held
}

/** Whether voice activity detection currently hears speech; `null` when no detection ran. */
export function speechHeard(vadProbability: number | null): boolean | null {
  return vadProbability === null ? null : vadProbability >= SPEECH_PROBABILITY
}
