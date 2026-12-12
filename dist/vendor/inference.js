const asset = (name) => new URL(name, import.meta.url);
async function getAsset(name, signal) {
  const response = await fetch(asset(name), { signal });
  if (!response.ok) throw new Error("识别模型加载失败，请检查网络后重试。");
  return response;
}

/** Load once per analysis worker. onProgress measures model bytes downloaded (0..1). */
export async function loadBasketballModel({
  onProgress = () => {},
  signal,
} = {}) {
  const ort = await import("./ort.wasm.min.mjs");
  ort.env.wasm.numThreads = 1;
  ort.env.wasm.proxy = false;
  ort.env.wasm.wasmPaths = asset("./").href;
  const manifest = await (await getAsset("model.json", signal)).json();
  const model = new Uint8Array(manifest.bytes);
  let offset = 0;
  onProgress(0);
  for (const part of manifest.chunks) {
    const bytes = new Uint8Array(
      await (await getAsset(part.name, signal)).arrayBuffer(),
    );
    if (bytes.length !== part.bytes)
      throw new Error("识别模型下载不完整，请重试。");
    model.set(bytes, offset);
    offset += bytes.length;
    onProgress(offset / model.length);
  }
  if (signal?.aborted) throw signal.reason;
  const session = await ort.InferenceSession.create(model, {
    executionProviders: ["wasm"],
  });
  if (signal?.aborted) {
    await session.release();
    throw signal.reason;
  }
  return { ort, session };
}
