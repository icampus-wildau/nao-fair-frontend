const collator = new Intl.Collator('de', { numeric: true, sensitivity: 'base' })
export function alphabetical<T>(items: readonly T[], label: (item: T) => string): T[] { return [...items].sort((a, b) => collator.compare(label(a), label(b))) }
export const FIELD_LABELS: Record<string, string> = {
  volume: 'Lautstärke', speech_speed: 'Sprechtempo', tts_language: 'Sprache', posture: 'Haltung', microphone_enabled: 'Mikrofon', stt_enabled: 'Spracherkennung', llm_enabled: 'Modell im Gespräch',
  listen_seconds: 'Zuhör-Timeout', history_reset_seconds: 'Kontext zurücksetzen bei Inaktivität nach', response_timeout_seconds: 'Max. LLM-Antwortzeit', follow_up_delay_seconds: 'Mikrofon-Reaktivierung nach TTS',
  llm_model: 'Modell', temperature: 'Temperatur', max_tokens: 'Maximale Antwort', region: 'Gladia-Region', endpointing_seconds: 'Endpunktung', max_utterance_seconds: 'Maximale Äußerung',
  audio_enhancer: 'Audioverbesserung', language: 'Erkennungssprache', system_prompt_id: 'System-Prompt', knowledge_ids: 'Hintergrundwissen', local_context_id: 'Örtlicher Kontext', personality_id: 'Persönlichkeit',
  tts_replacements: 'TTS-Ersetzungen', stt_vocabulary: 'STT-Vokabular', triggers: 'Sensorzuordnungen', dialogs: 'Dialoge', active_dialog_id: 'Aktiver Dialog', autostart_enabled: 'Aktiviert im Autostart', name: 'Name', description: 'Beschreibung', delivery: 'Wiedergabe', yield_next: 'Laufende Zeile nicht unterbrechen', phrase: 'Wortlaut',
}
export function valueLabel(value: unknown, library: readonly { id: string; name: string }[] = []): string {
  if (value === null || value === undefined || value === '') return '—'
  if (typeof value === 'boolean') return value ? 'An' : 'Aus'
  if (Array.isArray(value)) return value.map(item => valueLabel(item, library)).join(', ') || 'Keine'
  if (typeof value === 'object') return Object.entries(value).map(([key, entry]) => `${FIELD_LABELS[key] ?? key}: ${valueLabel(entry, library)}`).join('; ')
  return library.find(item => item.id === value)?.name ?? String(value)
}
export function changeLines(before: object | null, after: object | null, library: readonly { id: string; name: string }[] = []): string[] {
  if (!before || !after) return []
  const a = before as Record<string, unknown>, b = after as Record<string, unknown>
  return Object.keys(b).filter(key => key !== 'revision' && JSON.stringify(a[key]) !== JSON.stringify(b[key])).map(key => `${FIELD_LABELS[key] ?? key}: ${valueLabel(a[key], library)} → ${valueLabel(b[key], library)}`)
}
export function textStats(text: string) { return { words: text.trim().match(/\S+/gu)?.length ?? 0, tokens: Math.ceil([...text].length / 4) } }
export function searchExcerpt(text: string, needle: string): string {
  if (!needle.trim()) return ''
  const index = text.toLocaleLowerCase('de').indexOf(needle.toLocaleLowerCase('de'))
  if (index < 0) return ''
  const start = Math.max(0, index - 40)
  return `${start ? '…' : ''}${text.slice(start, index + needle.length + 70).replace(/\s+/gu, ' ')}${text.length > index + needle.length + 70 ? '…' : ''}`
}
export interface SystemReport { api_version: number; started_at: string; checks: Record<string, { state: string; detail: string; action: string }>; conversation_ready: boolean }
export interface References { applied: boolean; scenarios: { id: string; name: string }[] }
