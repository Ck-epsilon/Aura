// Pure state helpers for the in-app call. There is no telephony API here:
// "calling" means a local call panel over the existing chat/voice channels.
export const CALL_IDLE = 'idle'
export const CALL_DIALING = 'dialing'
export const CALL_CONNECTED = 'connected'
export const CALL_CONNECT_DELAY_MS = 800

export const IDLE_CALL = Object.freeze({
  phase: CALL_IDLE,
  attempt: 0,
  startedAt: 0,
  connectedAt: 0,
  preCall: null,
})

export function startCallSession(previous, preCall, at, attempt) {
  if (previous.phase !== CALL_IDLE) return previous
  return {
    phase: CALL_DIALING,
    attempt,
    startedAt: at,
    connectedAt: 0,
    preCall,
  }
}

export function connectCallSession(session, attempt, at) {
  if (session.phase !== CALL_DIALING || session.attempt !== attempt) return session
  return {
    ...session,
    phase: CALL_CONNECTED,
    connectedAt: at,
  }
}

export function hangUpCallSession(session) {
  if (session.phase === CALL_IDLE) return session
  return {
    phase: CALL_IDLE,
    attempt: session.attempt + 1,
    startedAt: 0,
    connectedAt: 0,
    preCall: null,
  }
}

export function callElapsedSeconds(session, now = Date.now()) {
  if (session.phase !== CALL_CONNECTED || !session.connectedAt) return 0
  return Math.max(0, Math.floor((now - session.connectedAt) / 1000))
}

export function callStatusText(session) {
  if (session.phase === CALL_DIALING) return '正在接通…'
  if (session.phase === CALL_CONNECTED) return '通话中'
  return '已挂断'
}
