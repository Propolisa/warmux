import { beforeEach, describe, expect, it } from 'vitest'
import { onBallot, tick, verdict, vote, VOTE_MS } from './vote'

const HOST = 1

describe('verdict', () => {
  it('a strict majority of the votes cast decides', () => {
    expect(verdict({ 2: true, 3: true, 1: false }, HOST)).toBe(true)
    expect(verdict({ 2: true, 3: false, 4: false }, HOST)).toBe(false)
  })
  it('a tie goes the host’s way, kept when it did not vote', () => {
    expect(verdict({ 1: true, 2: false }, HOST)).toBe(true)
    expect(verdict({ 1: false, 2: true }, HOST)).toBe(false)
    expect(verdict({ 2: true, 3: false }, HOST)).toBe(false)
  })
})

describe('a vote', () => {
  beforeEach(() => { vote.current = null; vote.result = null })

  it('the starter votes yes; the host counts once everyone voted', () => {
    onBallot({ voter: 2, kind: 'start', target: 3 }, HOST, 0)
    expect(tick([1, 2, 3, 4], HOST, HOST, 1000)).toBe(null)
    onBallot({ voter: 3, kind: 'no', target: 3 }, HOST, 1000) // the target has no say
    onBallot({ voter: 4, kind: 'no', target: 3 }, HOST, 1000)
    expect(tick([1, 2, 3, 4], HOST, HOST, 2000)).toBe(null)
    onBallot({ voter: 1, kind: 'yes', target: 3 }, HOST, 2000)
    expect(tick([1, 2, 3, 4], HOST, HOST, 3000)).toBe('kicked') // 2-1
    expect(tick([1, 2, 3, 4], HOST, 2, 3000)).toBe(null) // only the host counts
  })

  it('who does not vote does not count; time up, the host decides a tie', () => {
    onBallot({ voter: 1, kind: 'start', target: 3 }, HOST, 0)
    onBallot({ voter: 2, kind: 'no', target: 3 }, HOST, 0)
    expect(tick([1, 2, 3, 4], HOST, HOST, VOTE_MS - 1)).toBe(null)
    expect(tick([1, 2, 3, 4], HOST, HOST, VOTE_MS)).toBe('kicked')
  })

  it('one vote at a time; the host’s verdict ends it', () => {
    onBallot({ voter: 2, kind: 'start', target: 3 }, HOST, 0)
    onBallot({ voter: 4, kind: 'start', target: 2 }, HOST, 10)
    expect(vote.current?.target).toBe(3)
    onBallot({ voter: 2, kind: 'kept', target: 3 }, HOST, 20) // not the host's word
    expect(vote.current).not.toBe(null)
    onBallot({ voter: HOST, kind: 'kept', target: 3 }, HOST, 30)
    expect(vote.current).toBe(null)
    expect(vote.result).toMatchObject({ target: 3, kicked: false })
  })
})
