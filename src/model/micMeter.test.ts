import { describe, expect, it } from "vitest"
import {
  PEAK_HOLD_MS,
  RELEASE_MS,
  SEGMENTS,
  holdPeak,
  levelFraction,
  litSegments,
  peakSegment,
  segmentZone,
  smoothLevel,
  speechHeard,
} from "./micMeter"

describe("micMeter", () => {
  it("maps dBFS to the bar, clamped to -60..0", () => {
    expect(levelFraction(-96)).toBe(0)
    expect(levelFraction(-60)).toBe(0)
    expect(levelFraction(-30)).toBe(0.5)
    expect(levelFraction(5)).toBe(1)
    expect(litSegments(-96)).toBe(0)
    expect(litSegments(-30)).toBe(SEGMENTS / 2)
    expect(litSegments(0)).toBe(SEGMENTS)
  })

  it("puts the peak tick on the segment the peak reaches", () => {
    expect(peakSegment(-96)).toBe(-1)
    expect(peakSegment(-30)).toBe(7)
    expect(peakSegment(0)).toBe(SEGMENTS - 1)
  })

  it("splits the segments into noise, speech and clipping zones", () => {
    const zones = Array.from({ length: SEGMENTS }, (_, index) => segmentZone(index))
    expect(zones.filter((zone) => zone === "noise")).toHaveLength(3)
    expect(zones.filter((zone) => zone === "clip")).toHaveLength(2)
    expect(zones[0]).toBe("noise")
    expect(zones[3]).toBe("speech")
    expect(zones[13]).toBe("speech")
    expect(zones[SEGMENTS - 1]).toBe("clip")
  })

  it("attacks at once and releases slowly", () => {
    expect(smoothLevel(-50, -20, 100)).toBe(-20)
    const released = smoothLevel(-20, -60, RELEASE_MS)
    expect(released).toBeGreaterThan(-60)
    expect(released).toBeLessThan(-20)
    expect(released).toBeCloseTo(-60 + 40 / Math.E, 5)
    expect(smoothLevel(-20, -60, 10_000)).toBeCloseTo(-60, 3)
    expect(smoothLevel(-20, -60, 0, 0)).toBe(-60)
  })

  it("holds the peak for a second, then drops to the current peak", () => {
    let held = holdPeak(null, -20, 0)
    expect(held).toEqual({ dbfs: -20, since: 0 })
    held = holdPeak(held, -40, 500)
    expect(held).toEqual({ dbfs: -20, since: 0 })
    held = holdPeak(held, -10, 600)
    expect(held).toEqual({ dbfs: -10, since: 600 })
    held = holdPeak(held, -40, 600 + PEAK_HOLD_MS)
    expect(held).toEqual({ dbfs: -40, since: 600 + PEAK_HOLD_MS })
  })

  it("hears speech from a probability of 0.5, and says nothing without detection", () => {
    expect(speechHeard(null)).toBeNull()
    expect(speechHeard(0.49)).toBe(false)
    expect(speechHeard(0.5)).toBe(true)
  })
})
