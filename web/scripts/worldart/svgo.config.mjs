// SVGO for the world's SVGs (world-art.py passes it with --config; -p sets the precision).
// Transforms stay matrices: a rotation written as rotate(a cx cy) about a far centre
// (an Inkscape group's matrix far from the origin) moves its shape by hundreds of pixels
// when the angle is rounded (arcaderoom's spare cyan bulb came into view).
export default {
  multipass: true,
  plugins: [
    {
      name: 'preset-default',
      params: { overrides: { convertTransform: { convertToShorts: false } } },
    },
  ],
}
