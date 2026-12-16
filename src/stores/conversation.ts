import { computed, ref, watch } from "vue"
import { defineStore } from "pinia"
import {
  createOperatorClient,
  OPERATOR_OPTIONS,
  operatorUrl,
  type OperatorClient,
  type OperatorClientFactory,
} from "../api/operator"
import {
  applyConversationEvent,
  conversationLines,
  displayLabel,
  emptyConversation,
  joinConversation,
  leaveConversation,
} from "../model/conversation"
import { useConsole } from "./console"

export type ChannelStatus = "none" | "joining" | "open" | "waiting"

let factory: OperatorClientFactory = createOperatorClient

/** Tests replace the `zuruf-client` constructor. */
export function useOperatorClientFactory(next: OperatorClientFactory | null): void {
  factory = next ?? createOperatorClient
}

/**
 * The live conversation from Zuruf's operator channel, apart from Fair's configuration
 * and drafts (`console.ts`). One client per Zuruf session: Fair names the session with an
 * opaque id (picture `zuruf_session`, event `zuruf.session`); a new id or none drops the
 * client, the lines and the running turn.
 */
export const useConversation = defineStore("conversation", () => {
  const state = ref(emptyConversation(null))
  const channel = ref<ChannelStatus>("none")
  let client: OperatorClient | null = null

  function follow(session: string | null) {
    if (session === state.value.session && (client !== null || session === null)) return
    client?.close()
    client = null
    state.value = emptyConversation(session)
    channel.value = session === null ? "none" : "joining"
    if (session === null) return
    const current = factory(operatorUrl(), OPERATOR_OPTIONS)
    client = current
    const mine = () => client === current && state.value.session === session
    current.on("ready", (ready) => {
      if (!mine()) return
      state.value = joinConversation(state.value, ready)
      channel.value = "open"
    })
    current.on("event", (event) => {
      if (mine()) state.value = applyConversationEvent(state.value, event)
    })
    current.on("close", (info) => {
      if (!mine()) return
      // 503 (no session yet) and 1012 (replaced) end here too: not an error, the client retries.
      state.value = leaveConversation(state.value)
      channel.value = info.final ? "none" : "waiting"
    })
    current.connect().catch(() => {
      /* Closed for good: a newer session or none replaced this client. */
    })
  }

  const lines = computed(() => conversationLines(state.value))
  const displayState = computed(() => state.value.displayState)
  const label = computed(() => displayLabel(state.value))
  const answering = computed(() => displayState.value === "thinking" || displayState.value === "speaking")

  let unwatch: (() => void) | null = null
  function start() {
    if (unwatch) return
    const store = useConsole()
    unwatch = watch(() => store.screen.zurufSession?.id ?? null, follow, { immediate: true })
  }

  function stop() {
    unwatch?.()
    unwatch = null
    client?.close()
    client = null
    state.value = emptyConversation(null)
    channel.value = "none"
  }

  return { state, channel, lines, displayState, label, answering, follow, start, stop }
})
