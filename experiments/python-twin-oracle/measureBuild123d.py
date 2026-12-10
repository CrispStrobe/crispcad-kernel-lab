# SPDX-License-Identifier: MIT
"""Per-part volume, area and bounding box of build123d catalog twins.

    $KERNELCAD_CAD_PYTHON -I experiments/python-twin-oracle/measureBuild123d.py \
        catalog/kits/<kit>/<id>.py [...]
    ... measureBuild123d.py - < jobs.json   # [{"source": ..., "params": {...}, "tag": ...}]

Runs each source exactly as the catalog evaluator does (the meta/param/presets/
emit_part prelude of scripts/evalBuild123dCatalogAsset.py, default parameters or the
job's param overrides) and prints one JSON line per job:

    {"source": ..., "tag": ..., "ok": true, "ms": ..., "parts": {"<name>": {"volume": mm3,
     "area": mm2, "min": [x, y, z], "max": [x, y, z]}}}
    {"source": ..., "tag": ..., "ok": false, "ms": ..., "error": "..."}

Each emitted shape is measured where the script placed it (world frame, mm, Z up).
Development tool only: build123d (Apache-2.0) runs on OCP/OpenCASCADE (LGPL-2.1), so
it is never a runtime dependency of the lab (see the README next to this file).
"""

import importlib.util
import json
import os
import sys
import time
import traceback

HERE = os.path.dirname(os.path.abspath(__file__))
EVALUATOR = os.path.join(HERE, "..", "..", "scripts", "evalBuild123dCatalogAsset.py")


def load_evaluator():
    spec = importlib.util.spec_from_file_location("evalBuild123dCatalogAsset", EVALUATOR)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def measure(shape):
    box = shape.bounding_box(optimal=True)
    return {"volume": shape.volume, "area": shape.area,
            "min": [box.min.X, box.min.Y, box.min.Z], "max": [box.max.X, box.max.Y, box.max.Z]}


def run(evaluator, source, params):
    prelude = evaluator.Prelude(params)
    with open(source, encoding="utf-8") as fh:
        code = fh.read()
    namespace = {"__name__": "__kernelcad_catalog__", "__file__": os.path.abspath(source), "meta": prelude.meta,
                 "param": prelude.param, "presets": prelude.presets, "emit_part": prelude.emit_part}
    exec(compile(code, source, "exec"), namespace)
    prelude.check()
    return {part["name"]: measure(part["shape"]) for part in prelude.parts}


def main(args):
    import build123d  # noqa: F401  (fail early when the engine is missing)
    evaluator = load_evaluator()
    jobs = json.load(sys.stdin) if args == ["-"] else [{"source": a} for a in args]
    for job in jobs:
        source, params = job["source"], job.get("params") or {}
        t0 = time.perf_counter()
        try:
            row = {"source": source, "tag": job.get("tag"), "ok": True, "parts": run(evaluator, source, params)}
        except Exception as exc:  # one failing source must not stop the others
            line = next((f.lineno for f in reversed(traceback.extract_tb(exc.__traceback__)) if f.filename == source), None)
            row = {"source": source, "tag": job.get("tag"), "ok": False, "error": f"line {line}: {type(exc).__name__}: {exc}"[:400]}
        row["ms"] = round((time.perf_counter() - t0) * 1000)
        print(json.dumps(row), flush=True)


if __name__ == "__main__":
    main(sys.argv[1:])
