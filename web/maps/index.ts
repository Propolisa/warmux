// The maps' scene scripts (docs/3D-MAPS.md), by the name a map's config.xml
// gives in `<scene>`: each loaded when a map that names it is played (its
// own chunk, bundled: offline and on Pages alike).
import type { SceneModule } from '../src/render/layer3d/script'

export const SCENES: Record<string, () => Promise<SceneModule>> = {
  island: () => import('./island/scene.js'),
}
