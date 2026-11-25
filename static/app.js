"use strict";
const MASK = 1, EOS = 2, PAD = 0;
const $ = (s, r = document) => r.querySelector(s);
const esc = s => s.replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

/* ---------- tabs ---------- */
document.querySelectorAll(".tabs button").forEach(b => b.onclick = () => {
  document.querySelectorAll(".tabs button").forEach(x => x.classList.toggle("active", x === b));
  document.querySelectorAll(".tab").forEach(t => t.classList.toggle("active", t.id === "tab-" + b.dataset.tab));
});

/* ---------- workspace (shared by both tabs) ---------- */
function Workspace(root, { mode }) {
  root.appendChild($("#work-tpl").content.cloneNode(true));
  const q = s => $(s, root);
  const ui = {
    player: q(".player"), playerRow: q(".player-row"), go: q(".go"), range: q(".steps-range"), val: q(".steps-val"),
    trunc: q(".trunc"), err: q(".error"), decode: q(".decode"), loading: q(".loading"), replay: q(".replay"),
    result: q(".result"), resultBody: q(".result-body"), meta: q(".meta"),
    stepno: q(".stepno b"), stepTotal: q(".stepno"), committed: q(".committed"), bar: q(".bar div"), tokens: q(".tokens"),
    play: q(".play"), replayBtn: q(".replay-btn"), scrub: q(".scrub"), speed: q(".speed"),
    ldSteps: q(".ld-steps"), ldTime: q(".ld-time"),
  };
  const w = { source: null, data: null, idx: 0, timer: null, playing: false, busy: false };

  ui.range.oninput = () => ui.val.textContent = ui.range.value;
  ui.player.addEventListener("loadedmetadata", () => {
    if (mode === "upload" && ui.player.duration > 30) {
      showTrunc(ui.player.duration);
    }
  });
  function showTrunc(sec) {
    ui.trunc.textContent = `This audio is ${sec.toFixed(1)} s long. Only the first 30 s are transcribed.`;
    ui.trunc.classList.remove("hidden");
  }

  function setSource(src) {   // src: {sample} | {file}
    w.source = src;
    ui.go.disabled = !src;
    ui.err.classList.add("hidden");
    ui.trunc.classList.add("hidden");
    reset();
  }
  function reset() {
    stop();
    ui.decode.classList.add("hidden");
    ui.result.classList.add("hidden");
    w.data = null;
  }

  /* --- request --- */
  ui.go.onclick = async () => {
    if (!w.source || w.busy) return;
    w.busy = true; ui.go.disabled = true; reset();
    ui.err.classList.add("hidden");
    const steps = +ui.range.value;
    ui.decode.classList.remove("hidden");
    ui.replay.classList.add("hidden");
    ui.loading.classList.remove("hidden");
    ui.ldSteps.textContent = steps;
    const t0 = performance.now();
    const tick = setInterval(() => ui.ldTime.textContent = ((performance.now() - t0) / 1000).toFixed(1) + "s", 100);
    const fd = new FormData();
    fd.append("steps", steps);
    if (w.source.sample) fd.append("sample", w.source.sample); else fd.append("file", w.source.file);
    try {
      const r = await fetch("/api/transcribe", { method: "POST", body: fd });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.detail || `Server error (${r.status})`);
      w.data = j;
      if (j.truncated) showTrunc(j.audio_seconds);
      startReplay();
    } catch (e) {
      ui.decode.classList.add("hidden");
      ui.err.textContent = e.message; ui.err.classList.remove("hidden");
    } finally {
      clearInterval(tick); w.busy = false; ui.go.disabled = false;
    }
  };

  /* --- replay --- */
  function startReplay() {
    const d = w.data, n = d.frames.length;
    // step at which each slot was first committed
    d.commit = new Array(128).fill(null);
    d.frames.forEach((f, s) => f.forEach((t, j) => { if (d.commit[j] === null && t !== MASK) d.commit[j] = s; }));
    ui.loading.classList.add("hidden");
    ui.replay.classList.remove("hidden");
    ui.scrub.max = n - 1;
    draw(0);
    play();
  }
  function frameInterval() {
    const n = w.data.frames.length;
    return Math.min(450, Math.max(45, 6000 / n)) / +ui.speed.value;
  }
  function play() {
    const n = w.data.frames.length;
    if (w.idx >= n - 1) draw(0);
    w.playing = true; ui.play.classList.add("on");
    clearTimeout(w.timer);
    const step = () => {
      if (w.idx >= n - 1) return stop();
      draw(w.idx + 1);
      if (w.idx >= n - 1) return stop();
      w.timer = setTimeout(step, frameInterval());
    };
    w.timer = setTimeout(step, frameInterval());
  }
  function stop() {
    clearTimeout(w.timer); w.playing = false; ui.play.classList.remove("on");
  }
  ui.play.onclick = () => { if (!w.data) return; w.playing ? stop() : play(); };
  ui.replayBtn.onclick = () => { if (!w.data) return; draw(0); play(); };
  ui.scrub.oninput = () => { stop(); draw(+ui.scrub.value); };
  ui.speed.onchange = () => { if (w.playing) play(); };

  function draw(i) {
    const d = w.data, n = d.frames.length, f = d.frames[i], prev = i > 0 ? d.frames[i - 1] : null;
    w.idx = i;
    ui.scrub.value = i;
    ui.stepTotal.innerHTML = `Step <b>${i + 1}</b> / ${n}`;
    ui.bar.style.width = ((i + 1) / n * 100) + "%";
    const eos = f.indexOf(EOS);
    const limit = eos >= 0 ? eos : f.length;           // ignore everything after the first committed <eos>
    let html = "", run = 0, committed = 0;
    const flush = () => {
      if (!run) return;
      if (run > 3) html += `<span class="mask long">${run} masked</span>`;
      else html += `<span class="mask">&nbsp;</span>`.repeat(run);
      run = 0;
    };
    for (let j = 0; j < limit; j++) {
      const t = f[j];
      if (t === MASK) { run++; continue; }
      flush();
      if (t === PAD) continue;
      committed++;
      const piece = d.pieces[t] ?? "?";
      const ws = piece.startsWith("▁");
      const txt = ws ? piece.slice(1) : piece;
      const isNew = !prev || prev[j] === MASK;
      const rank = d.commit[j] / Math.max(1, n - 1);
      const a = (1 - rank * 0.85).toFixed(2);
      html += `<span class="tok${ws ? " ws" : ""}${isNew ? " new" : ""}" style="--a:${a}">${esc(txt)}</span>`;
    }
    flush();
    if (eos >= 0) html += `<span class="tok ws" style="--a:.9;color:var(--muted)">⟨end⟩</span>`;
    ui.tokens.innerHTML = html;
    ui.committed.textContent = `${f.filter(t => t !== MASK).length} / ${f.length} slots committed`;
    if (i === n - 1) showResult();
  }

  /* --- result --- */
  function showResult() {
    const d = w.data;
    if (!ui.result.classList.contains("hidden")) return;
    ui.meta.textContent = `${d.steps} steps · ${d.elapsed}s compute · ${d.audio_seconds}s audio`;
    if (d.alignment) {
      const col = (key, ops) => ops.map(o => o[key] == null ? "" : `<span class="w ${o.op}">${esc(o[key])}</span>`).join(" ");
      ui.resultBody.innerHTML = `
        <div class="wer-big"><b>${(d.wer * 100).toFixed(1)}%</b><span>word error rate · ${d.errors} errors in ${d.ref_words} reference words</span></div>
        <div class="cmp">
          <div class="col"><h3>Model output</h3><div class="words">${col("hyp", d.alignment) || "<i>(empty)</i>"}</div></div>
          <div class="col"><h3>Reference</h3><div class="words">${col("ref", d.alignment)}</div></div>
        </div>
        <div class="key"><span class="w correct">correct</span><span class="w sub">substitution</span><span class="w ins">insertion (in output only)</span><span class="w del">deletion (in reference only)</span></div>`;
    } else {
      ui.resultBody.innerHTML = `<div class="plain">${esc(d.text) || "<i>(no speech recognised)</i>"}</div>`;
    }
    ui.result.classList.remove("hidden");
  }

  return { setSource, ui };
}

/* ---------- test set tab ---------- */
(async function () {
  const ws = Workspace($("#work-test"), { mode: "test" });
  const insert = document.createElement("div");
  insert.className = "empty-hint";
  insert.textContent = "Select a clip from the list to begin.";
  ws.ui.playerRow.before(insert);
  ws.ui.playerRow.classList.add("empty");

  const list = $("#sample-list");
  let samples = [], filter = "all", sel = null;
  try { samples = await (await fetch("/api/samples")).json(); } catch { insert.textContent = "Could not load samples."; }
  function render() {
    list.innerHTML = "";
    samples.filter(s => filter === "all" || s.set === filter).forEach(s => {
      const li = document.createElement("li");
      if (s.id === sel) li.className = "sel";
      const clean = s.set === "test-clean";
      li.innerHTML = `<span class="nm">${esc(s.id.replace(/\.\w+$/, "").replace("test_", ""))}</span>
        <span class="badge ${clean ? "clean" : "other"}">${s.set}</span><span class="dur">${s.duration.toFixed(1)}s</span>`;
      li.onclick = () => {
        sel = s.id;
        ws.ui.player.src = `/api/samples/${encodeURIComponent(s.id)}/audio`;
        ws.ui.playerRow.classList.remove("empty");
        insert.remove();
        ws.setSource({ sample: s.id });
        render();
      };
      list.appendChild(li);
    });
  }
  render();
  document.querySelectorAll("#set-filter .chip").forEach(c => c.onclick = () => {
    document.querySelectorAll("#set-filter .chip").forEach(x => x.classList.toggle("active", x === c));
    filter = c.dataset.f; render();
  });
})();

/* ---------- upload tab ---------- */
(function () {
  const root = $("#work-upload");
  const ws = Workspace(root, { mode: "upload" });
  const input = $(".slot-input", root);
  input.innerHTML = `<label class="drop" tabindex="0">
      <svg viewBox="0 0 24 24" stroke-linecap="round" stroke-linejoin="round"><path d="M12 16V4m0 0L7 9m5-5l5 5M4 16v3a1 1 0 001 1h14a1 1 0 001-1v-3"/></svg>
      <strong>Drop an audio file here</strong>
      <span>or click to browse · wav, flac, ogg</span>
      <span class="fname"></span>
      <input type="file" accept=".wav,.flac,.ogg,.oga,audio/*">
    </label>
    <div class="rec">
      <button class="recbtn" type="button"><i></i><span>Record from microphone</span></button>
      <div class="meter"><div></div></div>
      <span class="rectime">0:00 / 0:30</span>
    </div>
    <p class="rec-note hidden"></p>
    <p class="drop-hint rec-tip">Mic recordings stop at 30 s. The model was trained on clean read speech, so noisy rooms or casual talking will hurt accuracy.</p>`;
  const drop = $(".drop", input), fi = $("input", drop), fname = $(".fname", drop);
  ws.ui.playerRow.classList.add("empty");
  let url = null;
  function take(file) {
    if (!file) return;
    if (url) URL.revokeObjectURL(url);
    url = URL.createObjectURL(file);
    ws.ui.player.src = url;
    ws.ui.playerRow.classList.remove("empty");
    fname.textContent = `${file.name} · ${(file.size / 1048576).toFixed(1)} MB`;
    ws.setSource({ file });
  }
  fi.onchange = () => take(fi.files[0]);

  /* --- microphone recording: capture raw PCM, encode a 16 kHz mono WAV in the browser --- */
  const MAXREC = 30;
  const recbtn = $(".recbtn", input), meter = $(".meter div", input), rectime = $(".rectime", input), recnote = $(".rec-note", input);
  let rec = null;
  const note = (msg) => { recnote.textContent = msg || ""; recnote.classList.toggle("hidden", !msg); };
  function encodeWav(chunks, inRate) {
    let n = 0; chunks.forEach(c => n += c.length);
    const x = new Float32Array(n); let o = 0; chunks.forEach(c => { x.set(c, o); o += c.length; });
    const ratio = inRate / 16000, m = Math.floor(n / ratio), y = new Int16Array(m);
    for (let i = 0; i < m; i++) {                       // box-filter downsample to 16 kHz
      const a = Math.floor(i * ratio), b = Math.max(a + 1, Math.min(n, Math.floor((i + 1) * ratio)));
      let sum = 0; for (let k = a; k < b; k++) sum += x[k];
      y[i] = Math.max(-1, Math.min(1, sum / (b - a))) * 32767;
    }
    const buf = new ArrayBuffer(44 + m * 2), v = new DataView(buf);
    const str = (p, t) => [...t].forEach((ch, i) => v.setUint8(p + i, ch.charCodeAt(0)));
    str(0, "RIFF"); v.setUint32(4, 36 + m * 2, true); str(8, "WAVEfmt "); v.setUint32(16, 16, true);
    v.setUint16(20, 1, true); v.setUint16(22, 1, true); v.setUint32(24, 16000, true); v.setUint32(28, 32000, true);
    v.setUint16(32, 2, true); v.setUint16(34, 16, true); str(36, "data"); v.setUint32(40, m * 2, true);
    new Int16Array(buf, 44).set(y);
    return new Blob([buf], { type: "audio/wav" });
  }
  async function startRec() {
    note("");
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) { note("Microphone recording is not available in this browser (it needs localhost or HTTPS)."); return; }
    let stream;
    try { stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: false, noiseSuppression: false } }); }
    catch (e) { note(e.name === "NotFoundError" ? "No microphone found." : "Microphone access was denied. Allow it in the browser's site settings and try again."); return; }
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    const src = ctx.createMediaStreamSource(stream), proc = ctx.createScriptProcessor(4096, 1, 1);
    const sink = ctx.createGain(); sink.gain.value = 0;
    const r = { stream, ctx, src, proc, sink, chunks: [], samples: 0, t0: performance.now() };
    proc.onaudioprocess = ev => {
      const d = new Float32Array(ev.inputBuffer.getChannelData(0)); r.chunks.push(d); r.samples += d.length;
      let e = 0; for (let i = 0; i < d.length; i++) e += d[i] * d[i];
      meter.style.width = Math.min(100, Math.sqrt(e / d.length) * 400) + "%";
    };
    src.connect(proc); proc.connect(sink); sink.connect(ctx.destination);
    r.timer = setInterval(() => {
      const t = r.samples / ctx.sampleRate, s = Math.floor(t);
      rectime.textContent = `0:${String(s).padStart(2, "0")} / 0:30`;
      if (t >= MAXREC) stopRec();
    }, 100);
    rec = r; recbtn.classList.add("on"); $("span", recbtn).textContent = "Stop recording";
  }
  function stopRec() {
    if (!rec) return;
    const r = rec; rec = null;
    clearInterval(r.timer);
    r.proc.disconnect(); r.src.disconnect(); r.stream.getTracks().forEach(t => t.stop());
    const rate = r.ctx.sampleRate; r.ctx.close();
    recbtn.classList.remove("on"); $("span", recbtn).textContent = "Record from microphone"; meter.style.width = "0";
    if (r.samples < rate * 0.3) { note("That recording was too short. Try again."); return; }
    const blob = encodeWav(r.chunks, rate);
    take(new File([blob], "recording.wav", { type: "audio/wav" }));
  }
  recbtn.onclick = () => rec ? stopRec() : startRec();
  ["dragenter", "dragover"].forEach(e => drop.addEventListener(e, ev => { ev.preventDefault(); drop.classList.add("over"); }));
  ["dragleave", "drop"].forEach(e => drop.addEventListener(e, ev => { ev.preventDefault(); drop.classList.remove("over"); }));
  drop.addEventListener("drop", ev => take(ev.dataTransfer.files[0]));
  drop.addEventListener("keydown", e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); fi.click(); } });
})();

/* ---------- results chart ---------- */
(function () {
  const steps = [8, 16, 32, 64, 128];
  const series = [
    { name: "test-clean", color: "#9b8cff", v: [31.3, 26.1, 23.5, 21.9, 20.8] },
    { name: "test-other", color: "#8b90a0", v: [42.2, 36.7, 33.9, 32.3, null] },
  ];
  const W = 760, H = 300, m = { l: 48, r: 90, t: 16, b: 38 };
  const x = i => m.l + (Math.log2(steps[i]) - 3) / 4 * (W - m.l - m.r);
  const y = v => m.t + (45 - v) / 30 * (H - m.t - m.b);   // axis 15..45
  let s = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="WER versus decoding steps">`;
  for (let v = 15; v <= 45; v += 10) {
    s += `<line x1="${m.l}" x2="${W - m.r}" y1="${y(v)}" y2="${y(v)}" stroke="#262a34"/>
          <text x="${m.l - 10}" y="${y(v) + 4}" text-anchor="end" fill="#8b90a0" font-size="11" font-family="ui-monospace,monospace">${v}%</text>`;
  }
  steps.forEach((st, i) => s += `<text x="${x(i)}" y="${H - 14}" text-anchor="middle" fill="#8b90a0" font-size="11" font-family="ui-monospace,monospace">${st}</text>`);
  s += `<text x="${(m.l + W - m.r) / 2}" y="${H}" text-anchor="middle" fill="#8b90a0" font-size="10">decoding steps</text>`;
  series.forEach(se => {
    const pts = se.v.map((v, i) => v == null ? null : [x(i), y(v)]).filter(Boolean);
    s += `<polyline fill="none" stroke="${se.color}" stroke-width="2.2" points="${pts.map(p => p.join(",")).join(" ")}"/>`;
    pts.forEach((p, i) => s += `<circle cx="${p[0]}" cy="${p[1]}" r="4" fill="#15171d" stroke="${se.color}" stroke-width="2"><title>${se.name}: ${se.v[i]}%</title></circle>`);
    const last = pts[pts.length - 1];
    s += `<text x="${last[0] + 10}" y="${last[1] + 4}" fill="${se.color}" font-size="12" font-family="ui-monospace,monospace">${se.name}</text>`;
  });
  $("#wer-chart").innerHTML = s + "</svg>";
})();
