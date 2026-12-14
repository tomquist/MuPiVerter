// Classic keeps ARD Sounds shows as "ard:<numeric id>"; NG wants the show's URN (urn:ard:show:<hex>).
// The ARD Audiothek GraphQL API answers browsers directly (Access-Control-Allow-Origin: *).

import { errorMessage } from './util.ts'

export const ARD_ENDPOINT = 'https://api.ardaudiothek.de/graphql'
// NG plays a show only by this exact form (providers/ardsounds, ParseShowReference)
const URN = /^urn:ard:show:[0-9a-f]{16}$/

export type FetchFn = (input: string, init?: RequestInit) => Promise<Response>

/** Numeric show id -> URN, for the ids the ARD knows. */
export async function resolveArdShows(ids: Iterable<string>, fetchFn: FetchFn = globalThis.fetch): Promise<Map<string, string>> {
  const result = new Map<string, string>()
  const unique = [...new Set(ids)].filter((id) => /^\d{1,15}$/.test(id))
  for (let i = 0; i < unique.length; i += 20) {
    const chunk = unique.slice(i, i + 20)
    const query = `query { ${chunk.map((id, n) => `s${n}: programSet(id: "${id}") { coreId }`).join(' ')} }`
    let data: Record<string, { coreId?: unknown } | null | undefined>
    try {
      const response = await fetchFn(ARD_ENDPOINT, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ query }),
      })
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      data = (await response.json())?.data ?? {}
    } catch (error) {
      throw new Error(`ARD Audiothek could not be asked: ${errorMessage(error)}`)
    }
    chunk.forEach((id, n) => {
      const urn = data[`s${n}`]?.coreId
      if (typeof urn === 'string' && URN.test(urn)) result.set(id, urn)
    })
  }
  return result
}
