import { describe, expect, it } from 'vitest'
import { inviteUrl, readInvite, roomKey, sha256, sillyPassword, WORDS } from './invite'

const PAGE = 'https://warmux.example/play/'
const RELAY = 'wss://relay.example'
const hash = (url: string) => url.slice(url.indexOf('#'))

describe('invite links', () => {
  it('leave the default relay out, and read it back as the default', () => {
    const url = inviteUrl(PAGE, { room: 'Warmux party', key: 'Xk3_-9aQ', relay: RELAY }, RELAY)
    expect(url).toBe(`${PAGE}#join?room=Warmux+party&key=Xk3_-9aQ`)
    expect(readInvite(hash(url), RELAY)).toEqual({ room: 'Warmux party', key: 'Xk3_-9aQ', relay: RELAY })
  })

  it('carry any other relay (a LAN or a tunnel)', () => {
    const invite = { room: 'lan.party_1', key: 'p&s=#?', relay: 'ws://192.168.1.5:8080' }
    const url = inviteUrl(PAGE, invite, RELAY)
    expect(url).toContain('relay=ws%3A%2F%2F192.168.1.5%3A8080')
    expect(readInvite(hash(url), RELAY)).toEqual(invite)
  })

  it('may have no password', () => {
    const url = inviteUrl(PAGE, { room: 'open', relay: RELAY }, RELAY)
    expect(url).toBe(`${PAGE}#join?room=open`)
    expect(readInvite(hash(url), RELAY)).toEqual({ room: 'open', relay: RELAY })
  })

  it('of older pages still carry a password (its key is derived on joining)', () => {
    expect(readInvite('#join?room=old&password=wobbly-banana-bazooka-4821', RELAY)).toEqual({ room: 'old', password: 'wobbly-banana-bazooka-4821', relay: RELAY })
  })

  it('are only hashes that name a room', () => {
    for (const h of ['', '#online', '#join', '#join?password=x', '#online?room=x']) expect(readInvite(h, RELAY)).toBeUndefined()
  })
})

describe('room keys', () => {
  const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('')

  it('are base64url(SHA-256("warmux:<room>:<password>")), 22 characters', async () => {
    const key = await roomKey('Warmux party', 'wobbly-banana-bazooka-4821')
    expect(key).toMatch(/^[\w-]{22}$/)
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode('warmux:Warmux party:wobbly-banana-bazooka-4821'))
    expect(key).toBe(btoa(String.fromCharCode(...new Uint8Array(digest))).replace(/\+/g, '-').replace(/\//g, '_').slice(0, 22))
  })

  it('differ by room and by password', async () => {
    const keys = await Promise.all([['a', 'p'], ['b', 'p'], ['a', 'q']].map(([r, p]) => roomKey(r, p)))
    expect(new Set(keys).size).toBe(3)
  })

  it('are the same without crypto.subtle (a LAN page over http)', async () => {
    expect(hex(sha256(new TextEncoder().encode('abc')))).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')
    for (const text of ['', 'é'.repeat(55), 'x'.repeat(64), 'warmux:'.repeat(40)]) {
      const bytes = new TextEncoder().encode(text)
      expect(hex(sha256(bytes))).toBe(hex(await crypto.subtle.digest('SHA-256', bytes)))
    }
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
