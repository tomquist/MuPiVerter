// Types shared by the converter modules.

export type Level = 'info' | 'warning' | 'skipped'

export interface Note {
  level: Level
  text: string
}

/** A JSON object as read from a file of the Classic box. */
export type JsonObject = Record<string, unknown>

export const isObject = (value: unknown): value is JsonObject => !!value && typeof value === 'object' && !Array.isArray(value)
