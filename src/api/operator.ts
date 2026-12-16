/**
 * The operator channel: Zuruf's own protocol on Fair's `/api/zuruf` (vschroeter/Zuruf#493).
 *
 * The app joins as `control` because Fair's gateway serves operators that way, but it
 * only reads: start, finish, text, say, interrupt, clear history and commands stay on
 * Fair's HTTP routes (`api/client.ts`), so robot state and Fair's rules see every action.
 * No window of the app only observes, so `/api/zuruf/watch` is unused here.
 */
import { ZurufClient, type ZurufClientOptions } from "zuruf-client"

export type OperatorClient = Pick<ZurufClient, "on" | "connect" | "close">

export type OperatorClientFactory = (url: string, options: ZurufClientOptions) => OperatorClient

export function operatorUrl(where: Pick<Location, "protocol" | "hostname" | "host" | "port"> = location): string {
  const protocol = where.protocol === "https:" ? "wss:" : "ws:"
  // Like `/api/events`: the dev server's second websocket goes to the API port directly.
  const host = where.port === "5173" ? `${where.hostname}:8000` : where.host
  return `${protocol}//${host}/api/zuruf`
}

export const OPERATOR_OPTIONS: ZurufClientOptions = {
  role: "control",
  name: "nao-fair",
  inputLevel: true,
  // Fair answers 503 while no session runs: the client simply tries again.
  reconnect: { initialDelayMs: 500, maxDelayMs: 5000 },
}

export const createOperatorClient: OperatorClientFactory = (url, options) => new ZurufClient(url, options)
