"""Standalone inference for the diffusion ASR model (frozen Whisper-base encoder + masked-diffusion decoder)."""
import json, math
from math import gcd
import numpy as np, torch, torch.nn as nn, torch.nn.functional as F
import soundfile as sf
from scipy.signal import resample_poly
from tokenizers import Tokenizer
from transformers import WhisperFeatureExtractor, WhisperModel

PAD, MASK, EOS = 0, 1, 2

class DiffASR(nn.Module):
    def __init__(self, vocab=512, d=384, layers=6, heads=6, ff=1536, L=128, d_audio=512, drop=0.1):
        super().__init__()
        self.audio_proj = nn.Sequential(nn.Conv1d(d_audio, d, kernel_size=3, stride=1, padding=1), nn.GELU())
        self.audio_norm = nn.LayerNorm(d)
        self.tok = nn.Embedding(vocab, d)
        self.pos = nn.Parameter(torch.randn(1, L, d) * 0.02)
        layer = nn.TransformerDecoderLayer(d, heads, ff, drop, activation="gelu",
                                           batch_first=True, norm_first=True)
        self.dec = nn.TransformerDecoder(layer, layers, norm=nn.LayerNorm(d))
        self.head = nn.Linear(d, vocab, bias=False)
        self.head.weight = self.tok.weight

    def forward(self, x, pad, y_noisy):
        mem = self.audio_norm(self.audio_proj(x.transpose(1, 2)).transpose(1, 2))
        h = self.tok(y_noisy) + self.pos
        h = self.dec(h, mem, memory_key_padding_mask=pad)
        return self.head(h)

def load_audio(path):
    """Any audio file -> float32 mono 16 kHz."""
    wav, sr = sf.read(path, dtype="float32", always_2d=True)
    wav = wav.mean(1)
    if sr != 16000:
        g = gcd(sr, 16000)
        wav = resample_poly(wav, 16000 // g, sr // g).astype(np.float32)
    return wav

class Transcriber:
    def __init__(self, bundle_dir, device="cpu"):
        cfg = json.load(open(f"{bundle_dir}/config.json"))
        self.cfg, self.device = cfg, device
        self.tok = Tokenizer.from_file(f"{bundle_dir}/tokenizer.json")
        self.model = DiffASR(**cfg["model"]).to(device).eval()
        self.model.load_state_dict(torch.load(f"{bundle_dir}/model.pt", map_location=device))
        self.fe = WhisperFeatureExtractor.from_pretrained(cfg["whisper"])
        full = WhisperModel.from_pretrained(cfg["whisper"])
        self.enc = full.encoder.to(device).eval()
        del full

    @torch.no_grad()
    def features(self, wav):
        wav = wav[: 30 * 16000]                                   # whisper's 30 s window
        f = self.fe(wav, sampling_rate=16000, return_tensors="pt").input_features.to(self.device)
        out = self.enc(f).last_hidden_state[0]                    # (1500, 512)
        out = out[: min(1500, int(np.ceil(len(wav) / 320)))].half().cpu()   # same fp16 rounding as training
        pooled = F.avg_pool1d(out.float().T.unsqueeze(0), 2, 2, ceil_mode=True)[0].T
        return pooled.half().float()                              # (T/2, 512) @ 25 Hz

    def ids_to_text(self, ids):
        out = []
        for i in ids:
            if i == EOS: break
            if i not in (PAD, MASK): out.append(i)
        return self.tok.decode(out)

    @torch.no_grad()
    def transcribe(self, wav, steps=32, return_history=False):
        x = self.features(wav)[None].to(self.device)
        L = self.cfg["L"]
        yy = torch.full((1, L), MASK, dtype=torch.long, device=self.device)
        done, hist = 0, []
        for k in range(1, steps + 1):
            logits = self.model(x, None, yy).float()
            logits[..., [PAD, MASK]] = float("-inf")
            conf, pred = logits.softmax(-1).max(-1)
            conf = conf.masked_fill(yy != MASK, -1.0)             # only masked slots compete
            target = math.ceil(L * k / steps)
            idx = conf.topk(target - done, dim=1).indices
            yy.scatter_(1, idx, pred.gather(1, idx))
            done = target
            if return_history: hist.append(yy[0].tolist())        # for a step-by-step unmasking animation
        text = self.ids_to_text(yy[0].tolist())
        return (text, hist) if return_history else text
