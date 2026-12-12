import {
  ALL_FORMATS,
  AudioSampleSink,
  AudioSampleSource,
  BlobSource,
  BufferTarget,
  CanvasSource,
  EncodedAudioPacketSource,
  EncodedPacketSink,
  Input,
  Mp4OutputFormat,
  Output,
  VideoSampleSink,
  canEncodeAudio,
  canEncodeVideo,
} from "./mediabunny.min.mjs";

const FPS = 30;
const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
function checkAbort(signal) {
  if (signal?.aborted)
    throw signal.reason ?? new DOMException("已取消生成", "AbortError");
}

function drawRank(ctx, rank, time) {
  if (!Number.isInteger(rank) || rank < 1) return;
  const u = Math.min(ctx.canvas.width, ctx.canvas.height) / 720;
  const reveal = time < 0.86;
  const progress = clamp((time - 0.66) / 0.2, 0, 1);
  const ease = progress * progress * (3 - 2 * progress);
  const width = 208 - ease * 108,
    height = 96 - ease * 48;
  const number = String(rank).padStart(2, "0");
  ctx.save();
  ctx.scale(u, u);
  ctx.translate(32, 28);
  ctx.fillStyle = "rgba(17,22,19,.95)";
  ctx.fillRect(0, 0, width, height);
  ctx.fillStyle = "#ff7042";
  ctx.fillRect(0, 0, 5, height);
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  if (reveal && ease < 0.5) {
    ctx.fillStyle = "#f9f3e4";
    ctx.font = "700 15px Arial, sans-serif";
    ctx.fillText("TOP PLAYS", 15, 18);
    ctx.fillText("RANK", 142, 68);
    ctx.fillStyle = "#ff7042";
    ctx.font = "italic 900 69px Arial, sans-serif";
    ctx.fillText(number, 11, 63);
  } else {
    ctx.fillStyle = "#f9f3e4";
    ctx.font = "700 15px Arial, sans-serif";
    ctx.fillText("NO.", 12, height / 2);
    ctx.fillStyle = "#ff7042";
    ctx.font = "italic 900 38px Arial, sans-serif";
    ctx.fillText(number, 42, height / 2 + 1);
  }
  ctx.restore();
}

async function attachSound(track, output) {
  if (!track) return null;
  const codec = await track.getCodec();
  const decoderConfig = await track.getDecoderConfig();
  if (
    codec &&
    decoderConfig &&
    output.format.getSupportedAudioCodecs().includes(codec)
  ) {
    const sink = new EncodedPacketSink(track);
    const source = new EncodedAudioPacketSource(codec);
    output.addAudioTrack(source);
    let metadata = { decoderConfig };
    return {
      source,
      async write(start, end, destination, signal) {
        const first =
          (await sink.getPacket(start)) ?? (await sink.getFirstPacket());
        if (!first) return;
        for await (const packet of sink.packets(first)) {
          checkAbort(signal);
          if (packet.timestamp >= end) break;
          // Choose each boundary's nearest complete coded packet (typically 10–23 ms).
          const middle = packet.timestamp + packet.duration / 2;
          if (middle < start || middle >= end) continue;
          const timestamp = destination + Math.max(0, packet.timestamp - start);
          const duration = Math.min(
            packet.duration,
            destination + end - start - timestamp,
          );
          if (duration <= 0) continue;
          await source.add(packet.clone({ timestamp, duration }), metadata);
          metadata = undefined;
        }
      },
    };
  }
  if (
    !(await track.canDecode()) ||
    !(await canEncodeAudio("aac", {
      sampleRate: await track.getSampleRate(),
      numberOfChannels: await track.getNumberOfChannels(),
    }))
  ) {
    throw new Error(
      "当前浏览器无法转换这段录像的声音。请使用带 AAC 音轨的 MP4。",
    );
  }
  const sink = new AudioSampleSink(track);
  const source = new AudioSampleSource({ codec: "aac", bitrate: 160000 });
  output.addAudioTrack(source);
  return {
    source,
    async write(start, end, destination, signal) {
      for await (const sample of sink.samples(Math.max(0, start - 0.1), end)) {
        try {
          checkAbort(signal);
          const lo = clamp(
            Math.round((start - sample.timestamp) * sample.sampleRate),
            0,
            sample.numberOfFrames,
          );
          const hi = clamp(
            Math.round((end - sample.timestamp) * sample.sampleRate),
            0,
            sample.numberOfFrames,
          );
          if (hi <= lo) continue;
          const trimmed = sample.trim(lo, hi);
          try {
            trimmed.setTimestamp(
              destination +
                Math.max(0, sample.timestamp + lo / sample.sampleRate - start),
            );
            await source.add(trimmed);
          } finally {
            trimmed.close();
          }
        } finally {
          sample.close();
        }
      }
    },
  };
}

/** Clips are in playback order. Each has start/end in seconds and optional rank (1..10).
 * onProgress is a 0..1 fraction. A null rank produces a clean regular highlight.
 */
export async function renderHighlightFile(
  file,
  clips,
  { onProgress = () => {}, signal } = {},
) {
  if (!(file instanceof Blob) || !clips?.length)
    throw new Error("先选择录像和要导出的回合。");
  checkAbort(signal);
  const input = new Input({
    source: new BlobSource(file),
    formats: ALL_FORMATS,
  });
  let out;
  try {
    const track = await input.getPrimaryVideoTrack();
    if (!track || !(await track.canDecode()))
      throw new Error("当前浏览器无法读取这段录像。请试试 H.264 格式的 MP4。");
    const firstVideo = await track.getFirstTimestamp();
    const lastVideo = await track.computeDuration();
    const duration = lastVideo - firstVideo;
    const selected = clips.map(({ start, end, rank }) => {
      if (!Number.isFinite(start) || !Number.isFinite(end))
        throw new Error("回合起止时间无效。");
      return {
        start: firstVideo + clamp(start, 0, duration),
        end: firstVideo + clamp(end, 0, duration),
        rank,
      };
    });
    if (selected.some((clip) => clip.end <= clip.start))
      throw new Error("回合超出录像时长。");
    const width = await track.getDisplayWidth(),
      height = await track.getDisplayHeight();
    const scale = Math.min(
      1,
      1280 / Math.max(width, height),
      720 / Math.min(width, height),
    );
    const canvas =
      typeof OffscreenCanvas === "function"
        ? new OffscreenCanvas(2, 2)
        : document.createElement("canvas");
    canvas.width = Math.max(2, Math.round((width * scale) / 2) * 2);
    canvas.height = Math.max(2, Math.round((height * scale) / 2) * 2);
    const ctx = canvas.getContext("2d", { alpha: false });
    const bitrate = clamp(
      Math.round(canvas.width * canvas.height * 6),
      1200000,
      6000000,
    );
    const options = { width: canvas.width, height: canvas.height, bitrate };
    if (!(await canEncodeVideo("avc", options))) {
      throw new Error(
        "这个浏览器无法导出 H.264 视频，请用新版 Chrome、Edge 或 Safari 打开。",
      );
    }
    const source = new CanvasSource(canvas, { codec: "avc", bitrate });
    const sink = new VideoSampleSink(track);
    out = new Output({
      format: new Mp4OutputFormat({ fastStart: "in-memory" }),
      target: new BufferTarget(),
    });
    out.addVideoTrack(source, { frameRate: FPS });
    const sound = await attachSound(await input.getPrimaryAudioTrack(), out);
    await out.start();
    const total = selected.reduce((n, clip) => n + clip.end - clip.start, 0);
    let destination = 0;
    onProgress(0);
    for (const { start, end, rank } of selected) {
      checkAbort(signal);
      const length = end - start;
      const count = Math.ceil(length * FPS - 1e-7);
      const times = Array.from({ length: count }, (_, i) =>
        Math.max(firstVideo, start + i / FPS),
      );
      let index = 0;
      for await (const frame of sink.samplesAtTimestamps(times)) {
        const offset = index / FPS;
        try {
          checkAbort(signal);
          if (!frame)
            throw new Error("无法读取所选回合的画面，请换一段录像再试。");
          frame.draw(ctx, 0, 0, canvas.width, canvas.height);
          drawRank(ctx, rank, offset);
          await source.add(
            destination + offset,
            Math.min(1 / FPS, length - offset),
            { keyFrame: index === 0 },
          );
        } finally {
          frame?.close();
        }
        if (++index % 5 === 0)
          onProgress(Math.min(0.99, (destination + offset) / total));
      }
      if (index !== count) throw new Error("画面读取不完整，请重新选择录像。");
      if (sound) await sound.write(start, end, destination, signal);
      destination += length;
      onProgress(Math.min(0.99, destination / total));
    }
    source.close();
    sound?.source.close();
    checkAbort(signal);
    await out.finalize();
    checkAbort(signal);
    onProgress(1);
    return new Blob([out.target.buffer], { type: "video/mp4" });
  } catch (error) {
    if (out?.state === "started") await out.cancel().catch(() => {});
    throw error;
  } finally {
    input.dispose();
  }
}
