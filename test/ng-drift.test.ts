import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { failedTests, findingsOf, olderThan } from '../tools/ng-drift.ts'

const drift = { version: '1.1.1-test.27', basis: '1.1.0', schema: 28, converterSchema: 28, settings: [] as string[] }

describe('ng-drift', () => {
  it('orders NG releases', () => {
    const order = ['1.1.0', '1.1.1-test.30', '1.1.1', '1.1.2-test.8', '1.1.2-test.10', '1.1.2', '1.2.0-test.1', '1.10.0']
    order.forEach((a, i) => order.forEach((b, k) => assert.equal(olderThan(a, b), i < k, `${a} < ${b}`)))
  })

  it('reads the failed tests of a junit report', () => {
    const junit = `<?xml version="1.0" encoding="utf-8"?>
<testsuites>
\t<testsuite name="restore into the real NG server" time="1.2">
\t\t<testcase name="restores a converted full backup" time="1.0" classname="test"/>
\t\t<testcase name="plays the converted media &amp; RFID cards" time="0.2" classname="test">
\t\t\t<failure type="testCodeFailure" message="card 04A1B2CC">AssertionError</failure>
\t\t</testcase>
\t\t<testcase name="skipped one" time="0" classname="test"><skipped type="skipped" message="x"/></testcase>
\t</testsuite>
</testsuites>`
    assert.deepEqual(failedTests(junit), ['plays the converted media & RFID cards'])
  })

  it('reports nothing when the converter matches', () => {
    assert.deepEqual(findingsOf({ channel: 'stable', outcome: 'success', version: '1.1.0', drift: { ...drift, version: '1.1.0' }, failed: [] }), [])
  })

  it('reports failed tests, a new schema and changed default settings', () => {
    const findings = findingsOf({
      channel: 'test',
      outcome: 'failure',
      version: drift.version,
      drift: { ...drift, schema: 29, settings: ['display.layout_mode: (missing) → "landscape"'] },
      failed: ['plays the converted media and RFID cards'],
    })
    assert.equal(findings.length, 3)
    assert.match(findings[0]!, /Real-NG tests fail \(test channel\)[\s\S]*- plays the converted media and RFID cards/)
    assert.match(findings[1]!, /Database schema 29 \(converter: 28\)/)
    assert.match(findings[2]!, /Default box settings differ \(1\)[\s\S]*display\.layout_mode/)
  })

  it('reports only failures for releases older than the one the converter follows', () => {
    const old = { ...drift, version: '1.1.0', basis: '1.1.2-test.8', schema: 28, converterSchema: 29, settings: ['display.layout_mode: "landscape" → (missing)'] }
    assert.deepEqual(findingsOf({ channel: 'previous', outcome: 'success', version: '1.1.0', drift: old, failed: [] }), [])
    const findings = findingsOf({ channel: 'previous', outcome: 'failure', version: '1.1.0', drift: old, failed: ['restores a converted full backup'] })
    assert.equal(findings.length, 1)
    assert.match(findings[0]!, /Real-NG tests fail \(previous channel\)/)
  })

  it('reports a job that stopped before writing a drift report', () => {
    const [finding] = findingsOf({ channel: 'test', outcome: 'failure', version: '1.2.0', drift: null, failed: [] })
    assert.match(finding!, /stopped before reporting tests/)
  })
})
