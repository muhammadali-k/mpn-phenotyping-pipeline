"""Generate a small synthetic cohort so the pipeline runs end-to-end without PHI.

Writes, under data/synthetic/:
  - {pv,et,mf}_cases.csv / _controls.csv : one row per patient (input format)
  - demographics.csv                     : what the demographics query returns
  - labs.csv                             : what the structured-lab queries return

The note / report text columns carry a short synthetic narrative followed by an
[ANSWER_KEY] JSON block. In DEMO_MODE the notebook's mock LLM simply returns that
block, so no real model call is needed. Real clinical notes are free text; the
answer key is a demo convenience only.
"""
import json
import random
from datetime import date, timedelta
from pathlib import Path

import pandas as pd

OUT = Path("data/synthetic")
OUT.mkdir(parents=True, exist_ok=True)
rng = random.Random(42)

# Verbose LLM variable names per disease/source -> canonical field name.
# These names match the rename dictionaries in the notebook (Stage 2).
SCHEMA = {
    "PV": {
        "note": {
            "PV Diagnosis (Note)": "dx", "Thrombotic Event History (Notes)": "thrombotic",
            "JAK2 mutation (Note)": "jak", "Hypercellularity Status (Notes)": "hyper",
            "Percentage Cellularity (Notes)": "cellularity", "Trilineage Growth (Notes)": "trilineage",
            "Hemoglobin (g/dL) (Notes)": "hb", "Hematocrit (%) (Notes)": "hct",
            "Erythropoietin (IU/L) (Notes)": "epo",
        },
        "path": {
            "PV Diagnosis (Report)": "dx", "Hypercellularity Status (Report)": "hyper",
            "Percentage Cellularity (Report)": "cellularity", "Trilineage Growth (Report)": "trilineage",
            "JAK2 mutation (Report)": "jak", "Hemoglobin (g/dL) (Report)": "hb",
            "Hematocrit (%) (Report)": "hct", "Erythropoietin (IU/L) (Report)": "epo",
        },
    },
    "ET": {
        "note": {
            "ET Diagnosis (Note)": "dx", "Hypercellularity Status (Notes)": "hyper",
            "Percentage Cellularity (Notes)": "cellularity", "Thrombotic Event History (Notes)": "thrombotic",
            "Splenomegaly (Notes)": "spleno", "Megakaryocyte Proliferation (Notes)": "mega_prolif",
            "Megakaryocyte Atypia (Notes)": "mega_atypia", "Fibrosis Grade (Notes)": "fibrosis",
            "JAK2 mutation (Notes)": "jak", "CALR mutation (Notes)": "calr", "MPL mutation (Notes)": "mpl",
            "ASXL1 mutation (Notes)": "asxl", "EZH2 mutation (Notes)": "ezh", "TET2 mutation (Notes)": "tet",
            "IDH1/2 mutation (Notes)": "idh", "SRSF2 mutation (Notes)": "srsf", "SF3B1 mutation (Notes)": "sf",
            "Platelet Count (10^(9)/L) (Notes)": "plt", "Hemoglobin (g/dL) (Notes)": "hb",
            "WBC Count (10^(9)/L) (Notes)": "wbc", "LDH (IU/L) (Notes)": "ldh",
        },
        "path": {
            "ET Diagnosis (Report)": "dx", "Hypercellularity Status (Report)": "hyper",
            "Percentage Cellularity (Report)": "cellularity", "Megakaryocyte Proliferation (Report)": "mega_prolif",
            "Megakaryocyte Atypia (Report)": "mega_atypia", "Fibrosis Grade (Report)": "fibrosis",
            "JAK2 mutation (Report)": "jak", "CALR mutation (Report)": "calr", "MPL mutation (Report)": "mpl",
            "ASXL1 mutation (Report)": "asxl", "EZH2 mutation (Report)": "ezh", "TET2 mutation (Report)": "tet",
            "IDH1/2 mutation (Report)": "idh", "SRSF2 mutation (Report)": "srsf", "SF3B1 mutation (Report)": "sf",
            "Platelet Count (10^(9)/L) (Report)": "plt", "Hemoglobin (g/dL) (Report)": "hb",
            "WBC Count (10^(9)/L) (Report)": "wbc", "LDH (IU/L) (Report)": "ldh",
        },
    },
    "MF": {
        "note": {
            "MF Diagnosis (Note)": "dx", "Hypercellularity Status (Notes)": "hyper",
            "Percentage Cellularity (Notes)": "cellularity", "Constitutional Symptoms (Notes)": "constitutional",
            "Splenomegaly (Notes)": "spleno", "Megakaryocyte Proliferation (Notes)": "mega_prolif",
            "Megakaryocyte Atypia (Notes)": "mega_atypia", "Fibrosis Grade (Notes)": "fibrosis",
            "Reactive Fibrosis (Notes)": "reactive", "JAK2 mutation (Notes)": "jak",
            "CALR mutation (Notes)": "calr", "CALR-1 mutation (Notes)": "calr1", "MPL mutation (Notes)": "mpl",
            "ASXL1 mutation (Notes)": "asxl", "EZH2 mutation (Notes)": "ezh", "TET2 mutation (Notes)": "tet",
            "SRSF2 mutation (Notes)": "srsf", "IDH1/2 mutation (Notes)": "idh", "SF3B1 mutation (Notes)": "sf",
            "Unfavorable Karyotype (Notes)": "unf_karyo", "Very high risk Karyotype (Notes)": "vhr_karyo",
            "Hemoglobin (g/dL) (Notes)": "hb", "WBC Count (10^(9)/L) (Notes)": "wbc",
            "LDH (IU/L) (Notes)": "ldh", "Circulating Blasts (%) (Notes)": "blast",
        },
        "path": {
            "MF Diagnosis (Report)": "dx", "Hypercellularity Status (Report)": "hyper",
            "Percentage Cellularity (Report)": "cellularity", "Megakaryocyte Proliferation (Report)": "mega_prolif",
            "Megakaryocyte Atypia (Report)": "mega_atypia", "Fibrosis Grade (Report)": "fibrosis",
            "Reactive Fibrosis (Report)": "reactive", "JAK2 mutation (Report)": "jak",
            "CALR mutation (Report)": "calr", "CALR-1 mutation (Report)": "calr1", "MPL mutation (Report)": "mpl",
            "ASXL1 mutation (Report)": "asxl", "EZH2 mutation (Report)": "ezh", "TET2 mutation (Report)": "tet",
            "SRSF2 mutation (Report)": "srsf", "IDH1/2 mutation (Report)": "idh", "SF3B1 mutation (Report)": "sf",
            "Unfavorable Karyotype (Report)": "unf_karyo", "Very high risk Karyotype (Report)": "vhr_karyo",
            "Hemoglobin (g/dL) (Report)": "hb", "WBC Count (10^(9)/L) (Report)": "wbc",
            "LDH (IU/L) (Report)": "ldh", "Circulating Blasts (%) (Report)": "blast",
        },
    },
}

# Which labs each disease pulls from the structured source.
LABS = {"PV": ["hb", "hct", "epo"],
        "ET": ["plt", "hb", "wbc", "ldh"],
        "MF": ["hb", "wbc", "ldh", "plt", "blast"]}


def _truth(disease, is_case):
    """Canonical ground-truth values for one synthetic patient."""
    yn = lambda p: "Yes" if rng.random() < p else "No"
    if disease == "PV":
        if is_case:
            return dict(dx="Yes", thrombotic=yn(0.4), jak="Yes", hyper="Yes",
                        cellularity=rng.choice([80, 90, "NA"]), trilineage="Yes",
                        hb=round(rng.uniform(16.8, 19.0), 1), hct=round(rng.uniform(50, 58), 1),
                        epo=round(rng.uniform(1.5, 4.0), 1))
        return dict(dx="No", thrombotic="No", jak="No", hyper="No",
                    cellularity=rng.choice([40, 50, "NA"]), trilineage="No",
                    hb=round(rng.uniform(12.5, 15.0), 1), hct=round(rng.uniform(38, 45), 1),
                    epo=round(rng.uniform(8, 20), 1))
    if disease == "ET":
        mut = rng.choice(["jak", "calr", "mpl"])
        base = dict(dx="No", thrombotic="No", spleno=yn(0.3), hyper=yn(0.3),
                    cellularity=rng.choice([60, 70, "NA"]), mega_prolif="No", mega_atypia="No",
                    fibrosis=rng.choice([0, 1]), jak="No", calr="No", mpl="No",
                    asxl=yn(0.1), ezh="No", tet=yn(0.2), idh="No", srsf="No", sf="No",
                    plt=round(rng.uniform(200, 400)), hb=round(rng.uniform(12, 15), 1),
                    wbc=round(rng.uniform(5, 9), 1), ldh=round(rng.uniform(150, 220)))
        if is_case:
            base.update(dx="Yes", mega_prolif="Yes", mega_atypia="Yes", fibrosis=rng.choice([0, 1]),
                        thrombotic=yn(0.4), plt=round(rng.uniform(500, 950)))
            base[mut] = "Yes"
        return base
    # MF
    mut = rng.choice(["jak", "calr", "mpl"])
    base = dict(dx="No", constitutional=yn(0.3), spleno=yn(0.3), hyper=yn(0.4),
                cellularity=rng.choice([60, 70, "NA"]), mega_prolif="No", mega_atypia="No",
                fibrosis=rng.choice([0, 1]), reactive="No", jak="No", calr="No", calr1="No",
                mpl="No", asxl=yn(0.2), ezh="No", tet=yn(0.2), srsf=yn(0.1), idh="No", sf="No",
                unf_karyo=yn(0.2), vhr_karyo="No", hb=round(rng.uniform(12, 15), 1),
                wbc=round(rng.uniform(5, 10), 1), ldh=round(rng.uniform(150, 220)),
                blast=rng.choice([0, 1]))
    if is_case:
        base.update(dx="Yes", mega_prolif="Yes", mega_atypia="Yes", fibrosis=rng.choice([2, 3]),
                    reactive="No", constitutional=yn(0.6), spleno="Yes",
                    hb=round(rng.uniform(8, 11), 1), wbc=round(rng.uniform(11, 30), 1),
                    ldh=round(rng.uniform(280, 600)), blast=rng.choice([1, 2, 3]))
        base[mut] = "Yes"
    return base


def _answer_block(disease, source, truth):
    """Verbose-key JSON answer block for one note/report, dropping a few values to NA."""
    keys = SCHEMA[disease][source]
    out = {}
    for vk, field in keys.items():
        val = truth.get(field, "NA")
        # Occasionally blank a lab in the note so structured/report coalescing is exercised.
        if source == "note" and field in ("hb", "hct", "epo", "plt", "wbc", "ldh", "blast") and rng.random() < 0.4:
            val = "NA"
        out[vk] = val
    return json.dumps(out)


def _text(disease, source, truth):
    kind = "PATHOLOGY REPORT" if source == "path" else "CLINICAL NOTE"
    return (f"SYNTHETIC {kind} (demo data, not real PHI).\n"
            f"Patient with suspected {disease}. Findings summarized for demonstration.\n\n"
            f"[ANSWER_KEY]\n{_answer_block(disease, source, truth)}\n")


def build():
    demographics, labs = [], []
    patient_id = 1000000
    for disease in ["PV", "ET", "MF"]:
        for status, n in [("case", 6), ("control", 6)]:
            rows = []
            for _ in range(n):
                patient_id += 1
                truth = _truth(disease, status == "case")
                gender = rng.choice(["Male", "Female"])
                age = rng.choice([45, 55, 58, 64, 70, 75])
                report_dt = date(2023, rng.randint(1, 12), rng.randint(1, 28))
                birth_dt = report_dt.replace(year=report_dt.year - age)
                has_note = (status == "case") or rng.random() < 0.6

                rows.append({
                    "patient_id": patient_id,
                    "report_date": report_dt.isoformat(),
                    "pathology_report_text": _text(disease, "path", truth),
                    "clinical_note_date": report_dt.isoformat() if has_note else None,
                    "clinical_note_text": _text(disease, "note", truth) if has_note else None,
                })

                demographics.append({"patient_id": patient_id, "birth_date": birth_dt.isoformat(), "gender": gender})
                for lab in LABS[disease]:
                    v = truth.get(lab)
                    if v in (None, "NA") or rng.random() < 0.25:
                        continue  # leave some labs missing -> falls back to note/report value
                    offset = rng.choice([3, 15, 45, 80, 120])  # 120 is outside the 90-day window
                    labs.append({"patient_id": patient_id, "lab": lab,
                                 "collection_date": (report_dt - timedelta(days=offset)).isoformat(),
                                 "value": v})
            pd.DataFrame(rows).to_csv(OUT / f"{disease.lower()}_{status}s.csv", index=False)

    pd.DataFrame(demographics).to_csv(OUT / "demographics.csv", index=False)
    pd.DataFrame(labs).to_csv(OUT / "labs.csv", index=False)
    print(f"Wrote synthetic cohort to {OUT.resolve()} "
          f"({len(demographics)} patients, {len(labs)} lab rows)")


if __name__ == "__main__":
    build()
