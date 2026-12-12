const $ = (id) => document.getElementById(id);
const modes = {
  top10: { label: "十佳球", help: "选出最多 10 个进球，按名次倒数出场。" },
  featured: {
    label: "精彩集锦",
    help: "挑出最多 6 段精彩进攻，按比赛顺序回看。",
  },
  all: { label: "进球集锦", help: "按比赛顺序，剪入所有识别到的进球。" },
};
const shareUrl = "https://dun-ma.github.io/hoopclips/";
const mode = () => $("mode").value;
const format = (t) =>
  `${Math.floor(t / 60)}:${String(Math.floor(t) % 60).padStart(2, "0")}`;
let file = null,
  busy = false,
  controller = null,
  resultUrl = null;
function showEditor(editing) {
  $("welcome").hidden = editing;
  $("form").hidden = !editing;
  $("drop").classList.toggle("editing", editing);
  $("drop").setAttribute("aria-labelledby", editing ? "edit-title" : "title");
}
function choose(f) {
  if (!f) return;
  file = f;
  $("source-type").value = "auto";
  $("filename").textContent = f.name;
  $("filemeta").textContent = `${(f.size / 1048576).toFixed(1)} MB`;
  $("error").hidden = true;
  $("result").hidden = true;
  $("out").pause();
  showEditor(true);
  if (!busy) $("generate").focus({ preventScroll: true });
}
function showError(text) {
  $("error").textContent = text;
  $("error").hidden = false;
}
function setBusy(value) {
  busy = value;
  for (const el of document.querySelectorAll(
    "#file,#hero-pick,#generate,#trial,#replace,#mode,#source-type,#back",
  ))
    el.disabled = value;
  $("job").hidden = !value;
}
function status(message, value) {
  $("status").textContent = message;
  $("progress").value = Math.max(0, Math.min(1, value));
}
function analyze(f, choice, signal) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(
      new URL("./analysis-worker.js", import.meta.url),
      { type: "module" },
    );
    const cleanup = () => {
      worker.terminate();
      signal.removeEventListener("abort", abort);
    };
    const abort = () => {
      cleanup();
      reject(new DOMException("取消", "AbortError"));
    };
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) {
      abort();
      return;
    }
    worker.onmessage = ({ data }) => {
      if (data.error) {
        cleanup();
        reject(Error(data.error));
      } else if (data.clips) {
        cleanup();
        resolve(data);
      } else status(data.message, data.value);
    };
    worker.onerror = () => {
      cleanup();
      reject(
        Error("浏览器未能启动剪辑工具，请用新版桌面 Chrome 或 Edge 重新打开。"),
      );
    };
    worker.postMessage({ file: f, mode: choice, sourceType: $("source-type").value });
  });
}
function showPlayNavigation(clips) {
  const nav = $("result-plays");
  nav.replaceChildren();
  const seek = at => {
    $("out").currentTime = at;
    $("out").play().catch(() => {});
  };
  const select = clips.length > 12 ? document.createElement("select") : null;
  if (select) {
    select.setAttribute("aria-label", "跳到指定进球");
    select.add(new Option("跳到指定进球", ""));
    select.onchange = () => { if (select.value !== "") seek(Number(select.value)); };
    nav.append(select);
  }
  const offsets = [];
  let offset = 0;
  for (const [i, clip] of clips.entries()) {
    const at = offset;
    offsets.push(at);
    offset += clip.end - clip.start;
    const label = clip.rank ? `第 ${clip.rank} 名` : `第 ${i + 1} 球`;
    const description = `${label} · 原片 ${format(clip.goal)}` + (clip.points ? ` · ${clip.points} 分` : "");
    if (select) {
      select.add(new Option(description, String(at)));
    } else {
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = clip.rank ? String(clip.rank).padStart(2, "0") : String(i + 1);
      button.title = description;
      button.setAttribute("aria-label", description);
      button.onclick = () => seek(at);
      nav.append(button);
    }
  }
  const markCurrent = () => {
    const current = offsets.findLastIndex(at => at <= $("out").currentTime + 0.025);
    if (select) select.selectedIndex = current + 1;
    else Array.from(nav.children).forEach((button, i) => {
      button.setAttribute("aria-current", String(i === current));
    });
  };
  $("out").ontimeupdate = markCurrent;
  markCurrent();
}
async function run(useTrial = false) {
  if (busy) return;
  if (!file && !useTrial) {
    $("file").click();
    return;
  }
  const choice = mode(),
    label = modes[choice].label;
  controller = new AbortController();
  const { signal } = controller;
  setBusy(true);
  showEditor(true);
  $("error").hidden = true;
  $("out").pause();
  $("sample").pause();
  $("result").hidden = true;
  status("正在读取比赛录像…", 0);
  try {
    if (typeof Worker === "undefined" || typeof VideoEncoder === "undefined")
      throw Error(
        "请在新版桌面 Chrome、Edge 或 Safari 中剪辑。也可以先观看比赛样片。",
      );
    if (useTrial) {
      const r = await fetch("./trial.mp4", { signal });
      if (!r.ok) throw Error("试剪片段没有加载成功，请重新试一次。");
      choose(
        new File([await r.blob()], "Shilo 半决赛 · 试剪片段.mp4", {
          type: "video/mp4",
        }),
      );
    }
    const { clips, events } = await analyze(file, choice, signal);
    const { renderHighlightFile } = await import("./vendor/export.js");
    status("正在生成 MP4…", 0.77);
    const blob = await renderHighlightFile(file, clips, {
      signal,
      onProgress: (p) => status("正在生成 MP4…", 0.77 + 0.23 * p),
    });
    signal.throwIfAborted();
    if (resultUrl) URL.revokeObjectURL(resultUrl);
    resultUrl = URL.createObjectURL(blob);
    $("out").src = resultUrl;
    $("download").href = resultUrl;
    $("download").download =
      file.name.replace(/\.[^.]+$/, "") + "-" + label + ".mp4";
    $("result-name").textContent =
      choice === "top10"
        ? clips.length === 10
          ? "本场十佳球"
          : "本场进球倒数"
        : label;
    const duration = clips.reduce((s, c) => s + c.end - c.start, 0);
    $("result-summary").textContent =
      `识别到 ${events} 个进球，选入 ${clips.length} 个回合 · ${format(duration)} · MP4`;
    showPlayNavigation(clips);
    $("result").hidden = false;
    $("result").scrollIntoView({ block: "start" });
  } catch (err) {
    if (err.name !== "AbortError")
      showError(err.message || "剪辑中断，请重新选择录像。");
    else showError("已取消剪辑，可以重新开始。");
  } finally {
    if (!file) showEditor(false);
    setBusy(false);
    controller = null;
  }
}
$("form").onsubmit = (e) => {
  e.preventDefault();
  run();
};
const sample = $("sample"),
  sampleBox = $("sample-box");
$("trial").onclick = () => {
  sampleBox.close();
  run(true);
};
$("cancel").onclick = () => controller?.abort();
$("file").onchange = (e) => choose(e.target.files[0]);
$("hero-pick").onclick = $("replace").onclick = () => $("file").click();
$("back").onclick = () => {
  file = null;
  $("file").value = "";
  $("result").hidden = true;
  $("error").hidden = true;
  $("out").pause();
  showEditor(false);
  $("hero-pick").focus();
};
$("drop").ondragover = (e) => {
  e.preventDefault();
  if (!busy) $("drop").classList.add("drag");
};
$("drop").ondragleave = () => $("drop").classList.remove("drag");
$("drop").ondrop = (e) => {
  e.preventDefault();
  $("drop").classList.remove("drag");
  if (!busy) choose(e.dataTransfer.files[0]);
};
$("mode").onchange = () => {
  const { help, label } = modes[mode()];
  $("intro").textContent = help;
  $("generate").textContent = "生成" + label;
};
for (const b of document.querySelectorAll("[data-close]"))
  b.onclick = () => {
    const dialog = b.closest("dialog");
    if (dialog === sampleBox) stopSample();
    dialog.close();
  };
$("guide-open").onclick = () => $("guide").showModal();
let chapters = [],
  renderChapters,
  sampleBuffer,
  requestId = 0;
function updateRank() {
  const selected = chapters.findLast((c) => c.at <= sample.currentTime + 0.025);
  for (const b of $("ranks").children)
    b.setAttribute(
      "aria-current",
      String(Number(b.dataset.rank) === selected?.rank),
    );
}
async function playSample(at) {
  const id = ++requestId;
  $("out").pause();
  if (at > 0 && !sample.src.startsWith("blob:")) {
    sampleBuffer ??= fetch("./sample.mp4")
      .then((r) => {
        if (!r.ok) throw Error();
        return r.blob();
      })
      .then((b) => URL.createObjectURL(b))
      .catch(() => {
        sampleBuffer = null;
        return "./sample.mp4";
      });
    const url = await sampleBuffer;
    if (!sampleBox.open || id !== requestId) return;
    sample.src = url;
  }
  const seek = () => {
    if (id === requestId && sampleBox.open && Number.isFinite(at))
      sample.currentTime = at;
  };
  if (sample.readyState >= 1) seek();
  else sample.addEventListener("loadedmetadata", seek, { once: true });
  try {
    await sample.play();
  } catch {
    sample.controls = true;
  }
}
function loadChapters() {
  return fetch("./sample.json")
    .then((r) => {
      if (!r.ok) throw Error();
      return r.json();
    })
    .then((list) => {
      chapters = list;
      for (const c of list) {
        const b = document.createElement("button");
        b.type = "button";
        b.textContent = String(c.rank).padStart(2, "0");
        b.dataset.rank = c.rank;
        b.setAttribute("aria-label", `播放第 ${c.rank} 名`);
        b.onclick = () => playSample(c.at);
        $("ranks").append(b);
      }
      updateRank();
    })
    .catch(() => {
      renderChapters = null;
    });
}
$("hero-watch").onclick = () => {
  sampleBox.showModal();
  renderChapters ??= loadChapters();
  playSample(sample.ended ? 0 : undefined);
};
function stopSample() {
  requestId++;
  sample.pause();
}
sampleBox.oncancel = stopSample;
sampleBox.onclose = () => {
  if (!sampleBox.open) stopSample();
};
sample.ontimeupdate = updateRank;
sample.onplay = () => $("out").pause();
$("out").onplay = () => sample.pause();
let toastTimer;
function toast(text) {
  $("toast").textContent = text;
  $("toast").hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    $("toast").hidden = true;
  }, 2700);
}
async function copyLink() {
  try {
    await navigator.clipboard.writeText(shareUrl);
    if ($("share-box").open) $("share-box").close();
    toast("网址已复制");
  } catch {
    if (!$("share-box").open) $("share-box").showModal();
    $("share-url").focus();
    $("share-url").select();
  }
}
$("share-url").value = shareUrl;
$("share").onclick = async () => {
  if (navigator.share) {
    try {
      await navigator.share({ title: "刚才那球 · 篮球十佳球", url: shareUrl });
      return;
    } catch (error) {
      if (error.name === "AbortError") return;
    }
  }
  await copyLink();
};
$("copy-url").onclick = copyLink;
