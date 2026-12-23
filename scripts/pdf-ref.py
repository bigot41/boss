# Reference text of a PDF, per page, from PyMuPDF: python -I scripts/pdf-ref.py in.pdf out.json [maxPages]
import json, sys
import pymupdf

doc = pymupdf.open(sys.argv[1])
n = min(len(doc), int(sys.argv[3])) if len(sys.argv) > 3 else len(doc)
json.dump({"pages": [doc[i].get_text("text") for i in range(n)]}, open(sys.argv[2], "w", encoding="utf-8"))
