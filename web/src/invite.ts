// Invite links and room keys. A room's password never leaves the page: host
// and guests alike hand the engine its key (roomKey), which the host compares
// as it did the password, so neither the wire nor a link carries the password
// (and the key opens only that room). An invite is a page URL whose hash says
// which room to join: `#join?room=<room>[&key=<key>][&relay=<url>]`. It sits
// after the hash, so the key never reaches a server; the relay is left out
// when it is the build's default (short links). Older links' `password=` still
// works: the page derives its key.

export interface Invite { room: string; key?: string; password?: string; relay: string }

/** The link to `invite` from the page at `page` (a URL without hash). */
export function inviteUrl(page: string, { room, key, relay }: Invite, defaultRelay: string): string {
  const params = new URLSearchParams({ room })
  if (key) params.set('key', key)
  if (relay !== defaultRelay) params.set('relay', relay)
  return `${page}#join?${params}`
}

/** The invite in a location hash, if it holds one (its relay: the default when left out). */
export function readInvite(hash: string, defaultRelay: string): Invite | undefined {
  const match = /^#join\?(.*)/.exec(hash)
  const params = new URLSearchParams(match?.[1])
  const room = params.get('room')
  if (!room) return undefined
  return { room, key: params.get('key') || undefined, password: params.get('password') || undefined, relay: params.get('relay') || defaultRelay }
}

/** This player's seat token in a room of a relay, kept by the page: one who
 *  left a running game comes back to its teams with it (engine network/seat.h). */
export function seatToken(relay: string, room: string, storage: Storage = localStorage): string {
  const KEY = 'warmux.seats', KEEP = 50 // the latest rooms'
  let seats: Record<string, string> = {}
  try { seats = JSON.parse(storage.getItem(KEY) ?? '{}') } catch {}
  const id = `${relay} ${room}`
  const seat = seats[id] ?? crypto.randomUUID()
  delete seats[id] // the latest last
  seats[id] = seat
  storage.setItem(KEY, JSON.stringify(Object.fromEntries(Object.entries(seats).slice(-KEEP))))
  return seat
}

/** What the others know a seat by, never its token (engine network/seat.h): base64url(SHA-256(token)). */
export const seatDigest = (token: string) => base64url(sha256(new TextEncoder().encode(token)))

/** The key of `room` locked by `password`: base64url(SHA-256("warmux:<room>:<password>")), 22 characters (132 bits). */
export async function roomKey(room: string, password: string): Promise<string> {
  const text = new TextEncoder().encode(`warmux:${room}:${password}`)
  // crypto.subtle only exists in secure contexts: a LAN page over http hashes by itself.
  return base64url(crypto.subtle ? await crypto.subtle.digest('SHA-256', text) : sha256(text))
}

// A digest's first 132 bits, as 22 base64url characters.
const base64url = (hash: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(hash))).replace(/\+/g, '-').replace(/\//g, '_').slice(0, 22)

// SHA-256 (FIPS 180-4), for pages without crypto.subtle. Its constants: the
// fractional parts of the first primes' cube and square roots.
const PRIMES: number[] = []
for (let n = 2; PRIMES.length < 64; n++) if (PRIMES.every((p) => n % p)) PRIMES.push(n)
const K = Uint32Array.from(PRIMES, (p) => (Math.cbrt(p) % 1) * 2 ** 32)

export function sha256(data: Uint8Array): ArrayBuffer {
  const H = Uint32Array.from(PRIMES.slice(0, 8), (p) => (Math.sqrt(p) % 1) * 2 ** 32)
  const bytes = new Uint8Array(((data.length + 72) >> 6) << 6)
  bytes.set(data)
  bytes[data.length] = 0x80
  const view = new DataView(bytes.buffer), w = new Uint32Array(64)
  view.setUint32(bytes.length - 4, data.length * 8)
  const rotr = (x: number, n: number) => (x >>> n) | (x << (32 - n))
  for (let at = 0; at < bytes.length; at += 64) {
    for (let i = 0; i < 64; i++) {
      w[i] = i < 16 ? view.getUint32(at + i * 4)
        : w[i - 16] + (rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3)) + w[i - 7] + (rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10))
    }
    let [a, b, c, d, e, f, g, h] = H
    for (let i = 0; i < 64; i++) {
      const t1 = h + (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) + ((e & f) ^ (~e & g)) + K[i] + w[i]
      const t2 = (rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))
      ;[h, g, f, e, d, c, b, a] = [g, f, e, (d + t1) | 0, c, b, a, (t1 + t2) | 0]
    }
    ;[a, b, c, d, e, f, g, h].forEach((v, i) => (H[i] += v))
  }
  const out = new DataView(new ArrayBuffer(32))
  H.forEach((v, i) => out.setUint32(i * 4, v))
  return out.buffer
}

// Silly but unguessable passwords ("wobbly-banana-bazooka-4194303"): three
// words of 64 (6 bits each) and a number below 2^22, 40 random bits.
export const WORDS = [
  ['wobbly sneaky grumpy soggy fluffy cheeky angry dizzy giddy smelly',
   'sleepy wonky bouncy crispy fuzzy jolly lumpy nutty pickled rusty sassy',
   'squishy stinky tipsy zesty goofy loopy bonkers clumsy crusty dopey',
   'frantic greasy hairy itchy jumpy kooky lanky mighty nervous oily pudgy',
   'quirky rowdy salty shifty sticky tiny turbo wacky weird wiggly yappy',
   'zippy bald bossy bubbly chubby cranky dusty explosive feisty frisky',
   'gooey'],
  ['banana worm penguin squid potato noodle pickle turnip walrus muffin',
   'waffle carrot sausage hamster badger ferret goose llama moose otter',
   'panda pigeon pudding radish sheep slug snail sock teapot toaster',
   'trumpet tuba weasel wombat yeti zombie biscuit cabbage chicken donut',
   'duck gnome goblin jelly kitten lobster mango meatball monkey mushroom',
   'nugget onion parsnip pumpkin raccoon sardine sprout tadpole toad trout',
   'unicorn beetle hedgehog parrot'],
  ['bazooka grenade dynamite airstrike shotgun uzi mine teleport jetpack',
   'parachute baseball blowtorch bowling cluster mortar napalm rope',
   'submachine flamethrower hammer bat cannon catapult crossbow anvil',
   'boomerang slingshot hook plunger whoopee boom kaboom blast fireball',
   'missile rocket torpedo nuke laser railgun pogo trampoline bungee',
   'magnet spring bubblegum confetti custard tickle pie snowball shrapnel',
   'kamikaze earthquake meteor tornado flail harpoon blunderbuss pitchfork',
   'cactus kazoo sledgehammer longbow'],
].map((lines) => lines.join(' ').split(' '))

/** A fresh room password (crypto.getRandomValues). */
export function sillyPassword(): string {
  const [a, b, c, n] = crypto.getRandomValues(new Uint32Array(4))
  return [WORDS[0][a % 64], WORDS[1][b % 64], WORDS[2][c % 64], n >>> 10].join('-')
}
