import './log' // first, to catch everything
import { createApp } from 'vue'
import './styles/tokens.css'
import './styles/base.css'
import './abacus/theme.css'
import App from './App.vue'
import './pwa'
import './wake'
import { useEngine } from './engine/session'
import './notify' // activity alerts of a network game, as the player chose
import './engine/snapshot' // ?snapshot=<url>, or a file dropped on the page

createApp(App).mount('#app')
// Boot the engine while the player looks at the menu, so a game starts in a second or two.
const idle = window.requestIdleCallback ?? setTimeout
idle(() => useEngine())
