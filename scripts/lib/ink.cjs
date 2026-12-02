/* Reading paint off a captured surface, shared by the display verifiers.
 *
 * Each of them captures a region of something rendered and asks the same
 * question of it: how much of it is bright enough to be glyph paint? A
 * frame-wide average cannot answer that — a dark room with thin white text
 * averages to almost nothing, and a surface that had lost its content but kept
 * a faint wash still clears a luma floor. Counting pixels at glyph brightness
 * is what separates "drew its verse" from "lit a page".
 *
 * GLYPH_LUMA = 200 is that brightness: white verse text, far above the dim
 * chrome a dark surface still draws (watermarks, idle rings, zone tags), and
 * below the ~95-100% a page with no stylesheet reaches. Each verifier keeps its
 * own floor and ceiling around it, measured on its own fixture.
 *
 * toBitmap's channel order is not part of Electron's contract, so byte 0 is
 * read as red. On white-on-black text every channel order gives the same luma;
 * a strongly coloured frame would need the real order and fresh measurements.
 */
const GLYPH_LUMA = 200;

/** Luma of the pixel at `index` in a BGRA bitmap, reading byte 0 as red. */
function lumaAt(buffer, index) {
  return (buffer[index] * 0.2126) + (buffer[index + 1] * 0.7152) + (buffer[index + 2] * 0.0722);
}

/** Share of a bitmap's pixels bright enough to be glyphs, 0 to 1. */
function inkShare(buffer) {
  let ink = 0;
  let pixels = 0;
  for (let i = 0; i < buffer.length; i += 4) {
    if (lumaAt(buffer, i) >= GLYPH_LUMA) ink += 1;
    pixels += 1;
  }
  return ink / Math.max(1, pixels);
}

module.exports = { lumaAt, inkShare };
