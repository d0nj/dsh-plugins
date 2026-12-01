import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { expiryWait, interactionOutcome } from './follow.js'

describe('expiryWait', () => {
  it('waits for the settle window after the last resize', () => {
    assert.equal(expiryWait(1000, 980, 3000), 30)
  })

  it('stops at the deadline when resizes keep arriving', () => {
    assert.equal(expiryWait(2990, 2995, 3000), 10)
  })

  it('reports a non-positive wait once the settle window has passed', () => {
    assert.ok(expiryWait(2000, 1000, 5000) <= 0)
  })
})

describe('interactionOutcome', () => {
  it('stops following when the reader interacts outside the anchor', () => {
    assert.equal(interactionOutcome({ inside: false, button: 0, key: null }), 'stop')
    assert.equal(interactionOutcome({ inside: false, button: null, key: 'Enter' }), 'stop')
  })

  it('stops following on a scroll gesture', () => {
    assert.equal(interactionOutcome({ inside: true, button: null, key: null }), 'stop')
  })

  it('keeps following through a primary click inside the anchor', () => {
    assert.equal(interactionOutcome({ inside: true, button: 0, key: null }), 'renew')
  })

  it('keeps following through activation keys inside the anchor', () => {
    assert.equal(interactionOutcome({ inside: true, button: null, key: 'Enter' }), 'renew')
    assert.equal(interactionOutcome({ inside: true, button: null, key: ' ' }), 'renew')
  })

  it('stops on a non-primary click inside the anchor', () => {
    assert.equal(interactionOutcome({ inside: true, button: 2, key: null }), 'stop')
  })
})
