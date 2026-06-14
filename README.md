# MPN Phenotyping Pipeline

Phenotypes **polycythemia vera (PV)**, **essential thrombocythemia (ET)** and **myelofibrosis (MF)**
patients from clinical notes and pathology reports. A large language model extracts structured
variables from free text; these are combined with structured laboratory values and classified using
WHO 2016/2022 diagnostic criteria and standard prognostic risk scores.

## Pipeline

1. **Extraction** — an LLM pulls structured variables from each note / report.
2. **Post-processing** — raw responses are harmonized into per-source tables.
3. **Structured tables** — demographics and structured labs are added from the clinical database.
4. **Source prioritization** — one value per variable is kept (structured lab > report > note).
5. **Diagnosis & prognosis** — WHO criteria + risk stratification (Conventional / IPSET / DIPSS /
   DIPSS+ / MIPSS-70 / MIPSS-70+ V2).

## Repository

```
mpn_pipeline.ipynb       # the pipeline — run top to bottom
make_synthetic_data.py   # generates the demo cohort in data/synthetic/
data/synthetic/          # small synthetic dataset (no PHI)
requirements.txt
```

## Quickstart (demo)

The pipeline ships with a synthetic cohort and runs with no credentials (`DEMO_MODE = True`).

```bash
pip install -r requirements.txt
python make_synthetic_data.py        # included already; regenerates if needed
jupyter notebook mpn_pipeline.ipynb  # run all cells
```

Outputs are written to `results/`, organized by stage (`01_extraction` … `05_diagnosis_prognosis`).
The final per-patient diagnosis + risk tables are in `results/05_diagnosis_prognosis/`.

## Running on your own data

1. Provide input CSVs in the format described in **Section 1** of the notebook and point
   `INPUT_FILES` at them.
2. Set `DEMO_MODE = False`.
3. Fill in `build_prompt()` (Stage 1) with your extraction prompt and set the `LLM_*` environment
   variables used by the client.
4. Implement `demo_fetch()` and the `*_fetch()` functions (Stage 3) with your database queries,
   returning the columns documented in the notebook.

The production prompts, SQL queries, and institutional code lists are intentionally omitted.

## Citation

If you use this code, please cite the associated medRxiv preprint (citation to be added).

## License

MIT — see [LICENSE](LICENSE).
