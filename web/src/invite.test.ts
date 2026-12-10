import { describe, expect, it } from 'vitest'
import { inviteUrl, readInvite, sillyPassword, WORDS } from './invite'

const PAGE = 'https://warmux.example/play/'
const RELAY = 'wss://relay.example'
const hash = (url: string) => url.slice(url.indexOf('#'))

describe('invite links', () => {
  it('leave the default relay out, and read it back as the default', () => {
    const url = inviteUrl(PAGE, { room: 'Warmux party', password: 'wobbly-banana-bazooka-4821', relay: RELAY }, RELAY)
    expect(url).toBe(`${PAGE}#join?room=Warmux+party&password=wobbly-banana-bazooka-4821`)
    expect(readInvite(hash(url), RELAY)).toEqual({ room: 'Warmux party', password: 'wobbly-banana-bazooka-4821', relay: RELAY })
  })

  it('carry any other relay (a LAN or a tunnel)', () => {
    const invite = { room: 'lan.party_1', password: 'p&s=#?', relay: 'ws://192.168.1.5:8080' }
    const url = inviteUrl(PAGE, invite, RELAY)
    expect(url).toContain('relay=ws%3A%2F%2F192.168.1.5%3A8080')
    expect(readInvite(hash(url), RELAY)).toEqual(invite)
  })

  it('may have no password', () => {
    const url = inviteUrl(PAGE, { room: 'open', relay: RELAY }, RELAY)
    expect(url).toBe(`${PAGE}#join?room=open`)
    expect(readInvite(hash(url), RELAY)).toEqual({ room: 'open', password: undefined, relay: RELAY })
  })

  it('are only hashes that name a room', () => {
    for (const h of ['', '#online', '#join', '#join?password=x', '#online?room=x']) expect(readInvite(h, RELAY)).toBeUndefined()
  })
})

describe('silly passwords', () => {
  it('are three words of 64 and a number below 2^22: 40 random bits', () => {
    for (const list of WORDS) {
      expect(new Set(list).size).toBe(64)
      for (const word of list) expect(word).toMatch(/^[a-z]+$/)
    }
    for (let i = 0; i < 100; i++) {
      const [a, b, c, n] = sillyPassword().split('-')
      expect([WORDS[0].includes(a), WORDS[1].includes(b), WORDS[2].includes(c)]).toEqual([true, true, true])
      expect(Number(n)).toBeLessThan(2 ** 22)
      expect(String(Number(n))).toBe(n)
    }
  })

  it('do not repeat', () => {
    const many = Array.from({ length: 1000 }, sillyPassword)
    expect(new Set(many).size).toBe(1000)
  })
})
