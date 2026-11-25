"""Smoke test: one clip through the model, then boot the server and hit the endpoints."""
import json, subprocess, sys, time, urllib.request
sys.path.insert(0, "bundle")
from asr_diffusion import Transcriber, load_audio

m = json.load(open("bundle/samples/manifest.json"))[0]
t = Transcriber("bundle")
t0 = time.time()
text = t.transcribe(load_audio("bundle/samples/" + m["file"]), steps=32)
print(f"HYP: {text}\nREF: {m['text']}\n({time.time() - t0:.2f}s)")

srv = subprocess.Popen([sys.executable, "app.py"])
try:
    for _ in range(120):
        try:
            urllib.request.urlopen("http://127.0.0.1:8077/api/samples"); break
        except Exception:
            time.sleep(1)
    for path in ["/", "/static/app.js", "/static/style.css", "/api/samples", f"/api/samples/{m['file']}/audio"]:
        print(path, urllib.request.urlopen("http://127.0.0.1:8077" + path).status)
finally:
    srv.terminate()
