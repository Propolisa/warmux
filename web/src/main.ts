import './log' // first, to catch everything
import { createApp } from 'vue'
import './styles/tokens.css'
import './styles/base.css'
import App from './App.vue'
import './pwa'
import './wake'
import { useEngine } from './engine/session'

createApp(App).mount('#app')
// Boot the engine while the player looks at the menu, so a game starts in a second or two.
const idle = window.requestIdleCallback ?? setTimeout
idle(() => useEngine())
