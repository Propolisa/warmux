// Invite links and room passwords. An invite is a page URL whose hash says
// which room to join: `#join?room=<room>[&password=<p>][&relay=<url>]`. It
// sits after the hash, so the password never reaches a server; the relay is
// left out when it is the build's default (short links).

export interface Invite { room: string; password?: string; relay: string }

/** The link to `invite` from the page at `page` (a URL without hash). */
export function inviteUrl(page: string, { room, password, relay }: Invite, defaultRelay: string): string {
  const params = new URLSearchParams({ room })
  if (password) params.set('password', password)
  if (relay !== defaultRelay) params.set('relay', relay)
  return `${page}#join?${params}`
}

/** The invite in a location hash, if it holds one (its relay: the default when left out). */
export function readInvite(hash: string, defaultRelay: string): Invite | undefined {
  const match = /^#join\?(.*)/.exec(hash)
  const params = new URLSearchParams(match?.[1])
  const room = params.get('room')
  if (!room) return undefined
  return { room, password: params.get('password') || undefined, relay: params.get('relay') || defaultRelay }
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
