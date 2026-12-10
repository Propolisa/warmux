// Votes to kick a player out of a network game, in its lobby or a match
// (docs/ARCHITECTURE.md, "Vote kick"). Any player starts one against another,
// and so votes yes; the others but the target vote yes or no for VOTE_MS. The
// ballots travel as the engine's ACTION_VOTE, each page keeps the tally, and
// the host counts: a strict majority of the votes cast decides, a tie goes the
// host's way (kept when it did not vote), those who did not vote do not count.
// Its verdict (`kicked` / `kept`) is the one every page shows.
import { reactive } from 'vue'
import type { Ballot } from './bridge'

export const VOTE_MS = 30_000
/** The host never told (it dropped): the vote is forgotten that much later. */
const ORPHAN_MS = 5_000
/** A result stays that long. */
const RESULT_MS = 4_000

export const vote = reactive({
  /** The running vote: whom against, who started it, when it ends (ms), the ballots by voter id. */
  current: null as null | { target: number; by: number; ends: number; ballots: Record<number, boolean> },
  /** The last verdict, shown until `until`. */
  result: null as null | { target: number; kicked: boolean; until: number },
  /** A controller brought the focus to the prompt (LT in a match). */
  focused: false,
})

/** Kicked out when the yes have it, or on a tie the host voted yes on. */
export function verdict(ballots: Record<number, boolean>, host: number): boolean {
  const votes = Object.values(ballots)
  const yes = votes.filter(Boolean).length
  return yes * 2 === votes.length ? ballots[host] === true : yes * 2 > votes.length
}

/** A ballot, ours included (the engine echoes them); `host`: the host's id. */
export function onBallot({ voter, kind, target }: Ballot, host: number, now = Date.now()) {
  const v = vote.current
  if (kind === 'start' && voter !== target && (!v || now > v.ends + ORPHAN_MS)) {
    vote.current = { target, by: voter, ends: now + VOTE_MS, ballots: { [voter]: true } }
    vote.result = null
  } else if ((kind === 'yes' || kind === 'no') && v?.target === target && voter !== target) {
    v.ballots[voter] = kind === 'yes'
  } else if ((kind === 'kicked' || kind === 'kept') && voter === host && v?.target === target) {
    vote.current = null
    vote.result = { target, kicked: kind === 'kicked', until: now + RESULT_MS }
  }
}

/** Once a second: the host's verdict once everyone voted or time is up (else
 *  null); stale votes and results go. `voters`: the players still in the game. */
export function tick(voters: number[], host: number, me: number, now = Date.now()): Ballot['kind'] | null {
  if (vote.result && now > vote.result.until) vote.result = null
  const v = vote.current
  if (!v) return null
  if (me !== host) {
    if (now > v.ends + ORPHAN_MS) vote.current = null
    return null
  }
  const done = now >= v.ends || voters.every((id) => id === v.target || id in v.ballots)
  return done ? (verdict(v.ballots, host) ? 'kicked' : 'kept') : null
}
