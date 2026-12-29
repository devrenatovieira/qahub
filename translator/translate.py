"""Traduz textos do inglês para o português do Brasil, sem rede. Lê e devolve uma lista JSON."""

import json
import re
import sys

import ctranslate2
import sentencepiece

MODEL = "/model"
# Código, endereços, versões, identificadores e termos que ninguém traduz passam intactos.
KEEP = re.compile(
    r"`[^`]*`|https?://\S+|\b(?:CVE|GHSA|CWE)-[\w-]+"
    r"|\b\w+(?:[._/:]\w+)+\b|\b\w*\d\w*(?:-\w+)+\b|\b[A-Z]\w*(?:-[A-Z]\w*)+\b|\b[a-z]+[A-Z]\w*"
    r"|(?<!\w)--?[a-z][\w-]+|\b(?:[A-Z]{5,}|[Pp]rototype pollution|strings?|arrays?|tags?|root|cookies?|tokens?|commits?|branch(?:es)?|USER|build|frameworks?|Server Actions?)\b"
)
# Palavras que o modelo entende em outro sentido.
REWRITE = [
    (r"\bMissing\b", "Absent"),
    (r"\bmissing\b", "absent"),
    (r"\bWorkarounds?\b", "Temporary solution"),
    (r"\bPatches\b", "Corrections"),
    (r"\bfixed in\b", "corrected in"),
    (r"\bcrafted\b", "specially prepared"),
    (r"\btyped arrays\b", "`typed arrays`"),
    (r"\bpg SQL\b", "SQL"),
    (r"(?m)^#+\s*", ""),
]
SENTENCE = re.compile(r"(?<=[.!?])\s+(?=[A-Z`\"'(])")

tokenizer = sentencepiece.SentencePieceProcessor(model_file=f"{MODEL}/sentencepiece.model")
translator = ctranslate2.Translator(f"{MODEL}/model", device="cpu", inter_threads=2, intra_threads=3)


def prepare(sentence: str) -> tuple[str, list[str]]:
    for pattern, replacement in REWRITE:
        sentence = re.sub(pattern, replacement, sentence)
    kept: list[str] = []

    def swap(match: re.Match[str]) -> str:
        kept.append(match.group(0))
        return f"X{len(kept)}X"

    return KEEP.sub(swap, sentence), kept


def restore(text: str, kept: list[str]) -> str | None:
    for i, original in enumerate(kept, 1):
        mark = re.compile(rf"X\s?{i}\s?X", re.I)
        if len(mark.findall(text)) != 1:
            return None
        text = mark.sub(lambda _: original, text)
    return text


def run(sentences: list[str]) -> list[str]:
    result = translator.translate_batch([tokenizer.encode(s, out_type=str) for s in sentences], beam_size=4, max_batch_size=32)
    return [tokenizer.decode(r.hypotheses[0]).replace("▁", " ").strip() for r in result]


def main() -> None:
    texts: list[str] = json.load(sys.stdin if len(sys.argv) < 2 else open(sys.argv[1], encoding="utf-8"))
    layout = [[SENTENCE.split(line) if re.search(r"[A-Za-z]{2}", line) else line for line in t.split("\n")] for t in texts]
    todo = list(dict.fromkeys(s for t in layout for line in t if isinstance(line, list) for s in line if s.strip()))
    prepared = [prepare(s) for s in todo]
    done = dict(zip(todo, map(restore, run([p for p, _ in prepared]), [k for _, k in prepared])))
    # Se um trecho protegido se perdeu, vale mais a frase inteira traduzida sem proteção.
    lost = [s for s in todo if done[s] is None]
    done.update(zip(lost, run(lost) if lost else []))
    for source, target in done.items():
        # Títulos não terminam em ponto; o modelo costuma acrescentar um.
        if target and target.endswith(".") and not source.rstrip().endswith("."):
            done[source] = target[:-1]
    out = ["\n".join(line if isinstance(line, str) else " ".join(done.get(s) or s for s in line) for line in t) for t in layout]
    json.dump(out, sys.stdout, ensure_ascii=False)


main()
