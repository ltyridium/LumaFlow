"""Optional local model adapter. Inputs and output boundaries are relative to each song."""
import os
os.environ["OPENBLAS_NUM_THREADS"] = "1"
os.environ["HF_HUB_OFFLINE"] = "1"
import argparse
from hashlib import sha256
import json
from pathlib import Path
import subprocess
import time
from types import SimpleNamespace

import numpy as np
import torch
from allin1_infer.models.loaders import _build_model_from_checkpoint, NAME_TO_FILE
from allin1_infer.spectrogram import STEM_NAMES, compute_spectrogram_from_stem_arrays
from allin1_infer.postprocessing.functional import postprocess_functional_structure
from allin1_infer.config import HARMONIX_LABELS
from scipy.ndimage import uniform_filter1d

ROOT = Path(os.environ.get("LUMAFLOW_ALLIN1_HOME", Path(__file__).resolve().parent))
WEIGHTS = ROOT / "weights"
CACHE = Path(os.environ.get("LUMAFLOW_ALLIN1_CACHE", ROOT / "cache"))


def decode(media, start, length):
    cmd = [os.environ.get("LUMAFLOW_FFMPEG", "ffmpeg"), "-nostdin", "-v", "error", "-protocol_whitelist", "file,pipe",
           "-ss", f"{start / 1000:.6f}", "-t", f"{length / 1000:.6f}", "-i", str(media),
           "-map", "0:a:0", "-vn", "-ac", "2", "-af", "aresample=44100:async=1:first_pts=0",
           "-f", "f32le", "pipe:1"]
    raw = subprocess.check_output(cmd, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
    return torch.from_numpy(np.frombuffer(raw, np.float32).reshape(-1, 2).T.copy())


def separator():
    import onnxruntime as ort
    options = ort.SessionOptions()
    options.enable_mem_pattern = False
    options.intra_op_num_threads = 4
    providers = [p for p in ("DmlExecutionProvider", "CPUExecutionProvider") if p in ort.get_available_providers()]
    return [ort.InferenceSession(str(WEIGHTS / f"{name}.fp16.onnx"), options, providers=providers)
            for name in STEM_NAMES]


def separate(wave, sessions):
    # Spleeter 4stems, 44.1 kHz stereo. Retain the original phase and recombine
    # channels after applying source masks, before computing mono features.
    window = torch.hann_window(4096)
    length = wave.shape[-1]
    stereo = torch.nn.functional.pad(wave, (1024, 2048))
    spec = torch.stft(stereo, 4096, 1024, window=window, pad_mode="constant", return_complex=True).transpose(1, 2)
    mono = torch.empty((4, spec.shape[1], spec.shape[2]), dtype=spec.dtype)
    for a in range(0, spec.shape[1], 2048):
        chunk = spec[:, a:a + 2048]
        n = chunk.shape[1]
        mag = torch.nn.functional.pad(chunk[:, :, :1024].abs(), (0, 0, 0, 2048 - n))
        x = mag.reshape(2, 4, 512, 1024).contiguous().numpy()
        est = torch.stack([torch.from_numpy(session.run(None, {"x": x})[0]).reshape(2, 2048, 1024)[:, :n]
                           for session in sessions])
        est.square_().add_(2.5e-11)
        est.div_(est.sum(0))
        mono[:, a:a+n, :1024] = (est * chunk[:, :, :1024]).mean(1)
        mono[:, a:a+n, 1024:] = (est.mean(-1, keepdim=True) * chunk[:, :, 1024:]).mean(1)
    result = {}
    for name, stem in zip(STEM_NAMES, mono):
        audio = torch.istft(stem.T, 4096, 1024, window=window, length=length + 1024)[1024:]
        result[name] = audio.mul_(32768).round_().clamp_(-32768, 32767).short().numpy()
    return result


def same_phrase(features, a, b):
    # Compare the vocal phrase and the backing independently, with ±1.5 s
    # tolerance for how each repetition was segmented.
    i, end = round(10 * a.start), round(10 * a.end)
    j, stop = round(10 * b.start), round(10 * b.end)
    if abs(j-i) < 300 or min(end-i, stop-j) < max(120, .75*max(end-i, stop-j)):
        return False
    for lag in range(-15,16):
        x, y = i + max(0, -lag), j + max(0, lag)
        n = min(end-x, stop-y, features.shape[1]-max(x,y))
        p, q = features[:, x:x+n], features[:, y:y+n]
        norm = np.sqrt((p*p).sum((1,2)) * (q*q).sum((1,2)))
        corr = (p*q).sum((1,2)) / np.maximum(.01,norm)
        if corr[3]>.60 and corr[:3].mean()>.60:
            return True
    return False


def reconcile_repeats(parts, logits, source):
    # Only resolve a weak verse/chorus decision against a clear counterpart.
    # Other functions (including instrumental reprises) keep their own labels.
    delta = logits[1:].softmax(0)
    margin = (delta[HARMONIX_LABELS.index("chorus")] - delta[HARMONIX_LABELS.index("verse")]).numpy()
    phrases = [(p, abs(margin[round(100*p.start):round(100*p.end)].mean()))
               for p in parts if p.label in ("verse", "chorus") and p.end-p.start>=12]
    weak = [p for p, m in phrases if m < .30]
    strong = [p for p, m in phrases if m > .50]
    if not weak or not strong:
        return
    spec = np.load(source, mmap_mode="r")
    n = spec.shape[1] // 10
    bands = spec[:, :10*n].reshape(4,n,10,9,9).mean(axis=(2,4))
    detail = bands - uniform_filter1d(bands, size=11, axis=1)
    features = np.clip(detail / np.maximum(detail.std(1,keepdims=True),.005),-3,3)
    for phrase in weak:
        votes = {ref.label for ref in strong if same_phrase(features,phrase,ref)}
        if len(votes)==1:
            phrase.label = votes.pop()


def classify(logits, config, features=None):
    result = SimpleNamespace(logits_section=logits[0:1], logits_function=logits[None, 1:])
    parts = postprocess_functional_structure(result, config)
    if features is not None:
        reconcile_repeats(parts, logits, features)
    return [dict(start=float(p.start), end=float(p.end), label=p.label) for p in parts]


def save_array(path, array):
    tmp = path.with_suffix(f".{os.getpid()}.tmp")
    with tmp.open("wb") as f:
        np.save(f, array)
    tmp.replace(path)


def needs_vocal_check(parts):
    kinds = {p["label"] for p in parts}
    instrumental = sum(p["end"]-p["start"] for p in parts if p["label"] in {"solo", "inst"})
    return len(kinds & {"verse", "chorus"}) == 1 and instrumental > parts[-1]["end"] / 2


def load_demucs():
    from demucs_infer.states import load_model
    path = WEIGHTS / "htdemucs.th"
    digest = sha256(path.read_bytes()).hexdigest()
    if digest != "8726e21a993978c7ba086d3872e7608d7d5bfca646ca4aca459ffda844faa8b4":
        raise ValueError("HTDemucs checksum mismatch")
    return load_model(path).eval()


def demucs_features(model, wave):
    from demucs_infer.apply import apply_model
    from allin1_infer.stems import quantize_stem_to_madmom_mono_int16
    audio = apply_model(model, wave.unsqueeze(0), shifts=0, overlap=.1, device="cpu")[0]
    stems = {k: quantize_stem_to_madmom_mono_int16(v) for k, v in zip(model.sources, audio)}
    return compute_spectrogram_from_stem_arrays(stems, 44100)


def predict(features, count, models):
    paths = [features.with_name(f"{features.stem}-fold{k}.npy") for k in range(count)]
    x = None
    scores = []
    for k, path in enumerate(paths):
        if not path.exists():
            if k not in models:
                models[k] = _build_model_from_checkpoint(WEIGHTS / NAME_TO_FILE[f"harmonix-fold{k}"], "cpu")
            if x is None:
                x = torch.from_numpy(np.load(features)).unsqueeze(0)
            pred = models[k](x)
            values = torch.cat([pred.logits_section, pred.logits_function[0]], dim=0)
            save_array(path, values.numpy())
            del pred
        scores.append(torch.from_numpy(np.load(path)))
    if models:
        cfg = next(iter(models.values())).cfg
    else:
        cfg = SimpleNamespace(fps=100, hop_size=441, sample_rate=44100, min_hops_per_beat=24)
    return classify(torch.stack(scores).mean(0), cfg, features)


@torch.inference_mode()
def run(media, songs, count, out):
    stat = media.stat()
    key = sha256(f"v1|{media.resolve()}|{stat.st_size}|{stat.st_mtime_ns}".encode()).hexdigest()[:24]
    folder = CACHE / key
    folder.mkdir(parents=True, exist_ok=True)
    sessions = None
    demucs = None
    models = {}
    results = []
    for i, song in enumerate(songs):
        t = time.monotonic()
        start, end = song["start_ms"], song["end_ms"]
        name = f"{round(start)}-{round(end)}"
        features = folder / f"{name}.npy"
        if not features.exists():
            if sessions is None:
                sessions = separator()
                print("backend", sessions[0].get_providers(), flush=True)
            stems = separate(decode(media, start, end - start), sessions)
            print("stems", i+1, round(time.monotonic()-t, 2), flush=True)
            spec = compute_spectrogram_from_stem_arrays(stems, 44100)
            del stems
            save_array(features, spec)
            print("features", i+1, round(time.monotonic()-t, 2), flush=True)
        parts = predict(features, count, models)
        # Some private environments have an additional research checkpoint.
        if count > 1 and (WEIGHTS / "htdemucs.th").is_file() and needs_vocal_check(parts):
            htd = folder / f"{name}-ht.npy"
            if not htd.exists():
                if demucs is None:
                    demucs = load_demucs()
                save_array(htd, demucs_features(demucs, decode(media, start, end - start)))
            parts = predict(htd, count, models)
        results.append(parts)
        print("song", i + 1, len(songs), len(results[-1]), round(time.monotonic()-t, 2), flush=True)
    out.write_text(json.dumps(results), encoding="utf8")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("media", type=Path)
    parser.add_argument("report", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--folds", type=int, choices=[1, 3, 8], default=3)
    args = parser.parse_args()
    torch.set_num_threads(min(os.cpu_count() or 1, 7))
    run(args.media, json.loads(args.report.read_text(encoding="utf-8-sig"))["songs"], args.folds, args.output)
