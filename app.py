"""Local demo server for the masked-diffusion ASR model."""
import json
import os
import tempfile
import threading
import time
from contextlib import asynccontextmanager
from pathlib import Path

import soundfile as sf
from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.responses import FileResponse, Response
from fastapi.staticfiles import StaticFiles

import sys

ROOT = Path(__file__).parent
BUNDLE = ROOT / "bundle"
SAMPLES = BUNDLE / "samples"
sys.path.insert(0, str(BUNDLE))
from asr_diffusion import Transcriber, load_audio, MASK, EOS, PAD  # noqa: E402

MAX_SECONDS = 30
MAX_UPLOAD_BYTES = 50 * 1024 * 1024

state = {}
lock = threading.Lock()
WAV_DIR = Path(tempfile.mkdtemp(prefix="asr_demo_wav_"))


@asynccontextmanager
async def lifespan(app):
    print("Loading model (first run downloads Whisper-base, ~300 MB)...")
    state["asr"] = Transcriber(str(BUNDLE), device="cpu")
    manifest = json.loads((SAMPLES / "manifest.json").read_text())
    state["samples"] = {m["file"]: m for m in manifest}
    state["manifest"] = manifest
    print("Model ready.")
    yield


app = FastAPI(lifespan=lifespan)


def align(ref, hyp):
    """Word-level Levenshtein alignment -> list of {op, ref, hyp}."""
    n, m = len(ref), len(hyp)
    d = [[0] * (m + 1) for _ in range(n + 1)]
    for i in range(n + 1):
        d[i][0] = i
    for j in range(m + 1):
        d[0][j] = j
    for i in range(1, n + 1):
        for j in range(1, m + 1):
            d[i][j] = min(d[i - 1][j - 1] + (ref[i - 1] != hyp[j - 1]), d[i - 1][j] + 1, d[i][j - 1] + 1)
    ops, i, j = [], n, m
    while i > 0 or j > 0:
        if i > 0 and j > 0 and d[i][j] == d[i - 1][j - 1] + (ref[i - 1] != hyp[j - 1]):
            ops.append({"op": "correct" if ref[i - 1] == hyp[j - 1] else "sub", "ref": ref[i - 1], "hyp": hyp[j - 1]})
            i, j = i - 1, j - 1
        elif i > 0 and d[i][j] == d[i - 1][j] + 1:
            ops.append({"op": "del", "ref": ref[i - 1], "hyp": None})
            i -= 1
        else:
            ops.append({"op": "ins", "ref": None, "hyp": hyp[j - 1]})
            j -= 1
    return ops[::-1], d[n][m]


@app.get("/api/samples")
def list_samples():
    return [
        {"id": m["file"], "set": m["set"], "duration": m["duration"]}
        for m in state["manifest"]
    ]


@app.get("/api/samples/{sample_id}/audio")
def sample_audio(sample_id: str):
    if sample_id not in state["samples"]:
        raise HTTPException(404, "Unknown sample")
    # Serve as WAV (universally playable). FileResponse supports Range requests, which Safari requires.
    out = WAV_DIR / (Path(sample_id).stem + ".wav")
    if not out.exists():
        data, sr = sf.read(str(SAMPLES / sample_id))
        sf.write(str(out), data, sr, format="WAV", subtype="PCM_16")
    return FileResponse(out, media_type="audio/wav")


@app.post("/api/transcribe")
def transcribe(
    steps: int = Form(32),
    sample: str = Form(None),
    file: UploadFile = File(None),
):
    if not 1 <= steps <= 128:
        raise HTTPException(400, "steps must be between 1 and 128")
    asr = state["asr"]
    sample_meta = None
    if sample:
        sample_meta = state["samples"].get(sample)
        if not sample_meta:
            raise HTTPException(404, "Unknown sample")
        wav = load_audio(str(SAMPLES / sample))
    elif file is not None:
        data = file.file.read(MAX_UPLOAD_BYTES + 1)
        if len(data) > MAX_UPLOAD_BYTES:
            raise HTTPException(413, "File too large (50 MB max)")
        suffix = os.path.splitext(file.filename or "")[1] or ".wav"
        with tempfile.NamedTemporaryFile(suffix=suffix, delete=False) as tmp:
            tmp.write(data)
        try:
            wav = load_audio(tmp.name)
        except Exception:
            raise HTTPException(400, "Could not read this audio file. Try a wav, flac or ogg file.")
        finally:
            os.unlink(tmp.name)
        if len(wav) == 0:
            raise HTTPException(400, "The audio file is empty.")
    else:
        raise HTTPException(400, "Provide a sample id or an audio file")

    seconds = len(wav) / 16000
    t0 = time.time()
    with lock:
        text, hist = asr.transcribe(wav, steps=steps, return_history=True)
    elapsed = time.time() - t0

    tok = asr.tok
    used = {i for frame in hist for i in frame}
    pieces = {i: tok.id_to_token(i) for i in used if i not in (PAD, MASK, EOS)}
    resp = {
        "text": text,
        "steps": steps,
        "frames": hist,
        "pieces": pieces,
        "audio_seconds": round(seconds, 2),
        "truncated": seconds > MAX_SECONDS,
        "elapsed": round(elapsed, 2),
    }
    if sample_meta:
        ref = sample_meta["text"].upper().split()
        hyp = text.upper().split()
        ops, errors = align(ref, hyp)
        resp.update(reference=sample_meta["text"], alignment=ops,
                    wer=errors / max(1, len(ref)), errors=errors, ref_words=len(ref))
    return resp


@app.get("/")
def index():
    return FileResponse(ROOT / "static" / "index.html")


app.mount("/static", StaticFiles(directory=ROOT / "static"), name="static")

if __name__ == "__main__":
    import uvicorn
    uvicorn.run(app, host="127.0.0.1", port=8077)
