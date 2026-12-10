// Large images decoded by the browser (web::DecodeImage, docs/ARCHITECTURE.md
// "Engine on the web"): libpng and libjpeg in wasm block the page for up to a
// second per map sky or ground on a phone, the browser decodes off the main
// thread. WebGL reads the pixels back exactly as stored (a 2D canvas would
// premultiply them: semi-transparent colours and the colour of transparent
// pixels would change), swizzled by a shader into SDL's ARGB8888 byte order,
// a strip at a time with the page painting in between. PNGs come out byte
// for byte as from libpng; JPEGs within a few levels of libjpeg (another IDCT).
#include <emscripten.h>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <string>

#include "web/bridge.h"

// Below this, IMG_Load blocks less than 20 ms on a slow phone and is faster
// than a trip through the browser (about 10 ms, mostly waiting).
static const uint64_t MIN_PIXELS = 512 * 512;

EM_ASYNC_JS(uint8_t*, decode_image, (const char* file, int alpha, int* size), {
  let bitmap, ptr = 0;
  try {
    const gl = (Module.imageGL ??= (() => {
      const gl = new OffscreenCanvas(1, 1).getContext('webgl2');
      const program = gl.createProgram();
      const shader = (type, source) => {
        const s = gl.createShader(type);
        gl.shaderSource(s, '#version 300 es\nprecision highp float;\n' + source);
        gl.compileShader(s);
        gl.attachShader(program, s);
      };
      // One triangle over the viewport; each pixel of the tile, as B G R A.
      shader(gl.VERTEX_SHADER, 'void main() { gl_Position = vec4(vec2(gl_VertexID & 1, gl_VertexID >> 1) * 4. - 1., 0, 1); }');
      shader(gl.FRAGMENT_SHADER, 'uniform highp sampler2D image; uniform float alpha; out vec4 color;\n' +
             'void main() { vec4 c = texelFetch(image, ivec2(gl_FragCoord.xy), 0); color = vec4(c.bgr, c.a * alpha); }');
      gl.linkProgram(program);
      if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program));
      gl.useProgram(program);
      gl.disable(gl.DITHER);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
      gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
      gl.alpha = gl.getUniformLocation(program, 'alpha');
      return gl;
    })());
    const bytes = FS.readFile(UTF8ToString(file));
    // PNG colours unpremultiplied, as stored; JPEG is opaque (asking it
    // unpremultiplied would convert it on the main thread). No image of the
    // game has a colour profile (colorSpaceConversion 'none' costs the same).
    const png = bytes[0] == 0x89;
    bitmap = await createImageBitmap(new Blob([bytes]), png ? { premultiplyAlpha: 'none' } : {});
    // Strips of 1 MB at most (tiles across when wider than a texture), read
    // back without blocking: into a buffer, copied once the GPU is done.
    const w = bitmap.width, h = bitmap.height, max = gl.getParameter(gl.MAX_TEXTURE_SIZE);
    const tw = Math.min(w, max), th = Math.min(h, max, Math.max(1, (1 << 18) / w | 0));
    if (!(ptr = _malloc(w * h * 4))) throw new Error('out of memory');
    const texture = () => {
      const t = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      return t;
    };
    const target = texture(), fb = gl.createFramebuffer(), strip = gl.createBuffer();
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, tw, th);
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, target, 0);
    const source = texture();
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, strip);
    gl.bufferData(gl.PIXEL_PACK_BUFFER, w * th * 4, gl.STREAM_READ);
    gl.uniform1f(gl.alpha, alpha);
    gl.pixelStorei(gl.PACK_ROW_LENGTH, w);
    for (let y = 0; y < h; y += th) {
      const ch = Math.min(th, h - y);
      for (let x = 0; x < w; x += tw) {
        const cw = Math.min(tw, w - x);
        gl.pixelStorei(gl.UNPACK_SKIP_PIXELS, x);
        gl.pixelStorei(gl.UNPACK_SKIP_ROWS, y);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, cw, ch, 0, gl.RGBA, gl.UNSIGNED_BYTE, bitmap);
        gl.viewport(0, 0, cw, ch);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
        gl.readPixels(0, 0, cw, ch, gl.RGBA, gl.UNSIGNED_BYTE, x * 4);
      }
      const done = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
      gl.flush();
      do await new Promise((resume) => setTimeout(resume, 1)); // the page paints
      while (gl.clientWaitSync(done, 0, 0) == gl.TIMEOUT_EXPIRED && !gl.isContextLost());
      gl.deleteSync(done);
      gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, HEAPU8, ptr + y * w * 4, w * ch * 4);
    }
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    gl.deleteBuffer(strip);
    gl.deleteFramebuffer(fb);
    gl.deleteTexture(source);
    gl.deleteTexture(target);
    if (gl.isContextLost()) throw new Error('WebGL context lost');
    HEAP32[size >> 2] = w;
    HEAP32[(size >> 2) + 1] = h;
  } catch (e) {
    console.warn('[warmux] the browser could not decode', UTF8ToString(file), e);
    _free(ptr);
    ptr = 0;
  }
  bitmap?.close();
  return ptr;
});

static uint32_t Be(const unsigned char* b, int n)
{
  uint32_t v = 0;
  while (n--) v = v << 8 | *b++;
  return v;
}

// Width × height from the header of a PNG or JPEG, 0 for anything else.
static uint64_t Pixels(const std::string& file)
{
  FILE* f = fopen(file.c_str(), "rb");
  if (!f) return 0;
  unsigned char b[24] = {0};
  uint64_t n = 0;
  if (fread(b, 1, sizeof b, f) == sizeof b && !memcmp(b, "\x89PNG", 4))
    n = (uint64_t)Be(b + 16, 4) * Be(b + 20, 4);
  else if (b[0] == 0xFF && b[1] == 0xD8) {
    // Segments: FF marker, length (2 bytes, itself included); a SOFn has
    // precision, height and width.
    fseek(f, 2, SEEK_SET);
    while (fread(b, 1, 9, f) == 9 && b[0] == 0xFF) {
      if (b[1] >= 0xC0 && b[1] <= 0xCF && b[1] != 0xC4 && b[1] != 0xC8 && b[1] != 0xCC) {
        n = (uint64_t)Be(b + 5, 2) * Be(b + 7, 2);
        break;
      }
      fseek(f, (long)Be(b + 2, 2) - 7, SEEK_CUR);
    }
  }
  fclose(f);
  return n;
}

uint8_t* web::DecodeImage(const std::string& file, bool alpha, int& w, int& h)
{
  if (web::InPageCall() || Pixels(file) < MIN_PIXELS)
    return NULL;
  int size[2];
  uint8_t* pixels = decode_image(file.c_str(), alpha, size);
  w = size[0];
  h = size[1];
  return pixels;
}
