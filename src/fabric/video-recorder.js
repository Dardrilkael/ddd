/**
 * Offline video capture: every frame gets its own timestamp, so the video plays
 * at normal speed however long each frame took to draw. Frames are encoded as
 * VP8 by the browser (WebCodecs) and wrapped in a WebM file here.
 */
const MAX_HEIGHT = 1080, KEY_EVERY = 2; // seconds

const bytes = (...parts) => {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) { out.set(part, at); at += part.length; }
  return out;
};
/** Big-endian integer of a fixed width. */
const uint = (value, width) => Uint8Array.from({length: width},
  (_, i) => Math.floor(value / 256 ** (width - 1 - i)) % 256);
const float = value => {
  const out = new Uint8Array(8);
  new DataView(out.buffer).setFloat64(0, value);
  return out;
};
const text = value => new TextEncoder().encode(value);
/** One EBML element: id, an 8-byte size, content. */
const element = (id, ...content) => {
  const body = bytes(...content);
  return bytes(uint(id, id > 0xffffff ? 4 : id > 0xffff ? 3 : id > 0xff ? 2 : 1),
    [1], uint(body.length, 7), body);
};

/** frames: [{data, time, key}] in order, time in milliseconds; the first is a key frame. */
export function webmFile(frames, {width, height, fps}) {
  const header = element(0x1a45dfa3,
    element(0x4282, text('webm')), element(0x4287, uint(2, 1)), element(0x4285, uint(2, 1)));
  const info = element(0x1549a966,
    element(0x2ad7b1, uint(1e6, 4)), // times are in milliseconds
    element(0x4489, float(frames.length * 1000 / fps)),
    element(0x4d80, text('ddd')), element(0x5741, text('ddd')));
  const tracks = element(0x1654ae6b, element(0xae,
    element(0xd7, uint(1, 1)), element(0x73c5, uint(1, 1)), element(0x83, uint(1, 1)),
    element(0x86, text('V_VP8')),
    element(0xe0, element(0xb0, uint(width, 2)), element(0xba, uint(height, 2)))));
  // A cluster starts at each key frame; the cues point to them for seeking.
  const clusters = [];
  for (const frame of frames) {
    if (frame.key) clusters.push({time: frame.time, blocks: []});
    const cluster = clusters.at(-1);
    cluster.blocks.push(element(0xa3,
      [0x81], uint(frame.time - cluster.time, 2), [frame.key ? 0x80 : 0], frame.data));
  }
  const packed = clusters.map(({time, blocks}) => element(0x1f43b675, element(0xe7, uint(time, 4)), ...blocks));
  const cues = positions => element(0x1c53bb6b, ...clusters.map(({time}, i) => element(0xbb,
    element(0xb3, uint(time, 4)),
    element(0xb7, element(0xf7, uint(1, 1)), element(0xf1, uint(positions[i], 6))))));
  // Positions count from the start of the segment content; their width is fixed.
  let at = info.length + tracks.length + cues(clusters.map(() => 0)).length;
  const positions = packed.map(cluster => { const here = at; at += cluster.length; return here; });
  return bytes(header, element(0x18538067, info, tracks, cues(positions), ...packed));
}

/** Records copies of a canvas over a plain background, one per add(). */
export async function createVideoRecorder({canvas, fps = 30, background = '#000'}) {
  if (typeof VideoEncoder === 'undefined') throw new Error('this browser cannot encode video (use Chrome or Edge)');
  const scale = Math.min(1, MAX_HEIGHT / canvas.height);
  const even = value => Math.max(2, Math.round(value * scale / 2) * 2);
  const width = even(canvas.width), height = even(canvas.height);
  const config = {codec: 'vp8', width, height, framerate: fps, bitrate: Math.round(width * height * fps * 0.15)};
  if (!(await VideoEncoder.isConfigSupported(config)).supported) throw new Error('VP8 encoding is not available');
  const copy = document.createElement('canvas');
  copy.width = width; copy.height = height;
  const context = copy.getContext('2d', {alpha: false});
  const frames = [];
  let count = 0, failure = null;
  const encoder = new VideoEncoder({
    output(chunk) {
      const data = new Uint8Array(chunk.byteLength);
      chunk.copyTo(data);
      frames.push({data, time: Math.round(chunk.timestamp / 1000), key: chunk.type === 'key'});
    },
    error(error) { failure = error; }
  });
  encoder.configure(config);
  return {
    get count() { return count; },
    /** True while the encoder is behind; wait before drawing the next frame. */
    get busy() { return encoder.encodeQueueSize > 4; },
    /** Call straight after the scene is drawn. */
    add() {
      if (failure) throw failure;
      context.fillStyle = background;
      context.fillRect(0, 0, width, height);
      context.drawImage(canvas, 0, 0, width, height);
      const frame = new VideoFrame(copy, {timestamp: Math.round(count * 1e6 / fps), duration: Math.round(1e6 / fps)});
      encoder.encode(frame, {keyFrame: count % (KEY_EVERY * fps) === 0});
      frame.close();
      count++;
    },
    /** The finished file, or null if no frame was added. */
    async finish() {
      await encoder.flush();
      encoder.close();
      if (failure) throw failure;
      return frames.length ? new Blob([webmFile(frames, {width, height, fps})], {type: 'video/webm'}) : null;
    }
  };
}
