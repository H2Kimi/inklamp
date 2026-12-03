export type StartupFailure = 'busy' | 'disk' | 'storage' | 'migration' | 'port' | 'frontend' | 'startup'

export type BackendReady = { type: 'ready'; port: number; code: string }
export type BackendMessage = BackendReady | { type: 'failed'; reason: StartupFailure }

export const BACKEND_STOP = 'stop'
