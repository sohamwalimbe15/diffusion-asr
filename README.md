# Diffusion ASR

A small speech recognition model that writes its transcript out of order. It starts with every word slot masked and, step by step, fills in the words it is most sure about first, like unmasking a sentence. This repo has the training notebook and a local web demo where you can watch the decoding happen.

<img src="assets/demo.png" alt="Demo screenshot" width="100%" />

---

## Overview

The model is a frozen Whisper-base encoder feeding a 15M-parameter masked-diffusion transformer decoder, in the style of LLaDA. I trained the decoder from scratch on about 60 hours of LibriSpeech (a random 60% of train-clean-100), with a 512-token BPE vocabulary and a 128-token window. No language model is used and decoding is greedy.

The demo runs it on CPU and lets you:

- Pick a clip from the LibriSpeech test set and see the model's output next to the reference, with the word error rate and the mistakes highlighted.
- Drop in your own audio (wav, flac or ogg) or record from the microphone. Only the first 30 seconds are used.
- Choose how many decoding steps to run, from 1 to 128. More steps is more accurate but slower.
- Replay the real decoding steps and see which words the model committed to first.

### Results

Word error rate on LibriSpeech, by number of decoding steps:

| Steps | test-clean | test-other |
|------:|-----------:|-----------:|
| 8     | 31.3%      | 42.2%      |
| 16    | 26.1%      | 36.7%      |
| 32    | 23.5%      | 33.9%      |
| 64    | 21.9%      | 32.3%      |
| 128   | 20.8%      | not measured |

Evaluated on the 2,584 of 2,611 (test-clean) and 2,915 of 2,932 (test-other) utterances that fit the 128-token window.

### Limitations

The model only saw read English audiobook speech, so expect it to do worse on noisy or conversational audio. It also makes spelling mistakes, like writing "THEOR" for "THEORY". It is a learning project, not a production recognizer.

---

## Repository Structure

```text
├── assets/
│   └── demo.png              # Screenshot of the demo
├── bundle/
│   ├── asr_diffusion.py      # Standalone inference code
│   ├── model.pt              # Trained decoder weights (57 MB)
│   ├── config.json
│   ├── tokenizer.json
│   └── samples/              # A few LibriSpeech test clips + manifest.json
├── notebooks/
│   └── diffusionllm.ipynb    # Training and evaluation (written for Google Colab)
├── static/                   # Demo frontend (plain HTML, CSS and JS)
├── app.py                    # FastAPI server for the demo
├── smoke.py                  # Quick check that the model and server work
├── requirements.txt
└── README.md
```

## Installation & Setup

You need Python 3.10 or higher. On an Apple Silicon Mac, make sure it is a native arm64 Python, because the x86_64 builds are stuck on an old PyTorch that recent `transformers` will not accept.

```bash
git clone https://github.com/<your-username>/diffusion-asr.git
cd diffusion-asr

python3 -m venv .venv
source .venv/bin/activate        # On Windows use: .venv\Scripts\activate
pip install -r requirements.txt

python app.py
```

Then open http://127.0.0.1:8077. The first run downloads the Whisper-base encoder (about 300 MB) from the Hugging Face hub. On an M-series Mac a transcription of a short clip takes around a second at 32 steps.

The microphone only works on `localhost` or HTTPS, which browsers require for mic access.

To check that everything is wired up, run `python smoke.py`. It transcribes one clip and checks that the server responds.

## Training

The notebook in `notebooks/` has the whole pipeline: extracting Whisper features, training the BPE tokenizer, training the decoder, evaluating at different step counts and exporting the `bundle/` folder. It was written for Google Colab with a GPU and expects your Google Drive to be mounted, so you will need to change the paths if you run it elsewhere.

## Credits

- [Whisper](https://github.com/openai/whisper) by OpenAI, used as the frozen audio encoder.
- [LibriSpeech](https://www.openslr.org/12) for the training and test data.
- The decoding scheme follows [LLaDA](https://arxiv.org/abs/2502.09992).
