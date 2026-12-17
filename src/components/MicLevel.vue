<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue"
import type { InputLevel } from "../model/conversation"
import {
  SCALE_MIN_DBFS,
  SEGMENTS,
  holdPeak,
  litSegments,
  peakSegment,
  segmentZone,
  smoothLevel,
  speechHeard,
  type PeakHold,
} from "../model/micMeter"

const props = defineProps<{ level: InputLevel | null }>()

const TICK_MS = 50
const reduceMotion = typeof matchMedia === "function" ? matchMedia("(prefers-reduced-motion: reduce)") : null

// What the bar shows: the measured RMS, released slowly; the peak tick on top.
const shown = ref(SCALE_MIN_DBFS)
const held = ref<PeakHold | null>(null)
let lastTick = performance.now()
let timer: ReturnType<typeof setInterval> | null = null

function tick() {
  const now = performance.now()
  const measured = props.level
  if (measured === null) {
    shown.value = SCALE_MIN_DBFS
    held.value = null
  } else {
    shown.value = smoothLevel(shown.value, measured.rms, now - lastTick, reduceMotion?.matches ? 0 : undefined)
    held.value = holdPeak(held.value, measured.peak, now)
  }
  lastTick = now
}

watch(() => props.level, () => {
  // A new measurement attacks at once; the release runs on the timer.
  const measured = props.level
  if (measured === null) return tick()
  const now = performance.now()
  held.value = holdPeak(held.value, measured.peak, now)
  if (measured.rms >= shown.value) shown.value = measured.rms
})

onMounted(() => {
  tick()
  timer = setInterval(tick, TICK_MS)
})
onBeforeUnmount(() => {
  if (timer !== null) clearInterval(timer)
})

const lit = computed(() => litSegments(shown.value))
const peakIndex = computed(() => (held.value === null ? -1 : peakSegment(held.value.dbfs)))
const segments = Array.from({ length: SEGMENTS }, (_, index) => ({ index, zone: segmentZone(index) }))
const dbText = computed(() => (props.level === null ? "–" : `${Math.round(props.level.rms)} dBFS`))
const speech = computed(() => (props.level === null ? null : speechHeard(props.level.vad)))
const listening = computed(() => props.level?.gate === true)
</script>

<template>
  <div class="mic-level" :class="{ 'is-empty': level === null, 'is-paused': level !== null && !listening }" data-mic-level>
    <span class="mic-label">
      <span class="mic-speech" :class="{ 'is-on': speech === true, 'is-unknown': speech === null }" :title="speech === null ? undefined : speech ? 'Sprache erkannt' : 'Keine Sprache'" data-mic-speech>
        <span class="dot" aria-hidden="true" />
        <span v-if="speech !== null" class="visually-hidden">{{ speech ? "Sprache erkannt" : "Keine Sprache" }}</span>
      </span>
      Mikrofon
    </span>
    <div
      v-if="level !== null"
      class="mic-bar"
      role="meter"
      aria-label="Mikrofonpegel"
      :aria-valuemin="SCALE_MIN_DBFS"
      aria-valuemax="0"
      :aria-valuenow="Math.round(level.rms)"
      :aria-valuetext="`${Math.round(level.rms)} dBFS`"
      :title="`Mikrofonpegel ${Math.round(level.rms)} dBFS`"
    >
      <span
        v-for="segment in segments"
        :key="segment.index"
        class="seg"
        :class="[`zone-${segment.zone}`, { 'is-lit': segment.index < lit, 'is-peak': segment.index === peakIndex }]"
      />
    </div>
    <div v-else class="mic-bar is-dim" data-mic-empty>
      <span v-for="segment in segments" :key="segment.index" class="seg" :class="`zone-${segment.zone}`" />
      <span class="mic-hint">Kein Mikrofonsignal</span>
    </div>
    <span class="mic-db" data-mic-db>{{ dbText }}</span>
  </div>
</template>

<style scoped>
.mic-level {
  --meter-amber: #e8a200;
  display: flex;
  align-items: center;
  gap: 0.75rem;
  height: 2.25rem;
  flex: none;
  font-size: 0.85rem;
  color: var(--ink);
}
.mic-level.is-paused { opacity: 0.45; }
.mic-label { display: inline-flex; align-items: center; gap: 0.4rem; color: var(--muted); flex: none; }
.mic-bar { position: relative; display: flex; flex: 1; gap: 2px; height: 1rem; min-width: 0; }
.mic-bar.is-dim { opacity: 0.45; }
.seg {
  flex: 1;
  border-radius: 1px;
  background: var(--raised);
  box-shadow: inset 0 0 0 1px var(--line);
  transition: background-color 60ms linear;
}
.seg.is-lit.zone-noise { background: var(--control); box-shadow: none; }
.seg.is-lit.zone-speech { background: var(--lime); box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--lime-ink) 45%, transparent); }
.seg.is-lit.zone-clip { background: var(--meter-amber); box-shadow: none; }
.seg.is-peak:not(.is-lit) { background: var(--charcoal); box-shadow: none; }
.seg.is-peak.is-lit { box-shadow: inset 0 -3px 0 var(--charcoal); }
.mic-hint { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; color: var(--muted); font-size: 0.8rem; background: color-mix(in srgb, var(--surface) 70%, transparent); }
.mic-db { width: 4.5rem; flex: none; text-align: right; font-family: var(--mono); font-variant-numeric: tabular-nums; }
/* The VAD's verdict as a dot in front of the label; no dot space is lost without a VAD. */
.mic-speech { display: inline-flex; }
.mic-speech.is-unknown .dot { visibility: hidden; }
.dot { width: 0.65rem; height: 0.65rem; border-radius: 50%; background: var(--raised); box-shadow: inset 0 0 0 1px var(--control); }
.is-on .dot { background: var(--lime); box-shadow: inset 0 0 0 1px var(--lime-ink); }
.visually-hidden { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
@media (prefers-reduced-motion: reduce) {
  .seg { transition: none; }
}
</style>
