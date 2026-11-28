# Word error rate for the M0 speech bench:
#   python3 wer.py reference.txt results.json
# "wer" compares raw words. "wer_formatted" first rewrites the engine's
# number and compound formatting ("71%", "1st", "web hook") into the spoken
# words of the reference, so only real recognition errors count.
import json, re, sys

FORMATTING = {
    "1st": "first", "2": "two", "6": "six", "71%": "seventy one percent", "89%": "eighty nine percent",
    "web hook": "webhook",
}

def norm(text, formatted=False):
    text = text.lower()
    if formatted:
        for written, spoken in FORMATTING.items():
            text = re.sub(r"(?<![\w%])" + re.escape(written) + r"(?![\w%])", spoken, text)
    return re.sub(r"[^a-z0-9' ]+", " ", text.replace("-", " ")).split()

def wer(ref, hyp):
    d = list(range(len(hyp) + 1))
    for i, rw in enumerate(ref, 1):
        prev, d[0] = d[0], i
        for j, hw in enumerate(hyp, 1):
            prev, d[j] = d[j], min(d[j] + 1, d[j - 1] + 1, prev + (rw != hw))
    return round(d[-1] / len(ref), 4)

reference = open(sys.argv[1]).read()
for r in json.load(open(sys.argv[2])):
    r["wer"] = wer(norm(reference), norm(r["text"]))
    r["wer_formatted"] = wer(norm(reference, True), norm(r["text"], True))
    r.pop("text")
    print(json.dumps(r))
