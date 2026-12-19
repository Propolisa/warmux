<script setup lang="ts">
// CreditsMenu (menu/credits_menu.cpp): authors.xml in a dark scrolling box,
// group titles light blue (the original's red), section titles yellow, "* Name aka nick from country: role".
import WxMenu from '../components/WxMenu.vue'
import { catalog, go } from '../store'
import { t } from '../i18n'
</script>

<template>
  <WxMenu :ok="true" :cancel="false" @ok="go('main')">
    <div class="credits">
      <template v-for="g in catalog!.credits" :key="g.title">
        <h2 class="group">{{ g.title }}</h2>
        <section v-for="s in g.sections" :key="s.title">
          <h3 class="section">{{ s.title }}</h3>
          <p v-for="p in s.people" :key="p.name + p.description">
            * {{ p.name }}<template v-if="p.nickname"> {{ t('aka') }} {{ p.nickname }}</template><template v-if="p.country"> {{ t('from') }} {{ p.country }}</template>: {{ p.description }}
          </p>
        </section>
      </template>
    </div>
  </WxMenu>
</template>

<style scoped>
.credits {
  flex: 1; overflow-y: auto; margin: 5vh 5vw 0; padding: var(--gap);
  background: var(--c-credits-box); color: var(--c-text-light); font-size: var(--f-small); font-weight: var(--bold); line-height: 1.17;
  border: 1px solid var(--c-text-light);
}
.group { margin: 1.5em 0 0.5em; font-size: var(--f-big); font-weight: var(--bold); color: var(--c-credits-team); }
.section { margin: 1em 0 0.3em 1.5em; font-size: var(--f-medium); font-weight: var(--bold); color: var(--c-credits-section); }
</style>
