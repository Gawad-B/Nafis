# Data

`npm run db:seed` reads three downloaded files, builds the virtual hospital and simulates its first 35 days.
It replaces everything in the `raw` and `ops` schemas, saved experiments included. Run `npm run db:start` and
`npm run db:migrate` first, or let `npm run hospital` do everything.

## Source files

| File | Source | Terms |
|---|---|---|
| `raw/nhamcs/ed2022.zip` | CDC/NCHS, National Hospital Ambulatory Medical Care Survey 2022, emergency department public-use file. <https://www.cdc.gov/nchs/nhamcs/> | NCHS public-use data: statistical analysis and reporting only. No attempt may be made to identify any person or establishment. |
| `raw/mimic/admissions.csv.gz`, `raw/mimic/icustays.csv.gz` | MIMIC-IV Clinical Database Demo 2.2, PhysioNet. <https://physionet.org/content/mimic-iv-demo/2.2/> | [Open Data Commons Open Database License (ODbL) 1.0](https://opendatacommons.org/licenses/odbl/1-0/). The files are unchanged. |

The codebook for the CDC file is
<https://ftp.cdc.gov/pub/Health_Statistics/NCHS/Dataset_Documentation/NHAMCS/doc22-ed-508.pdf>.

## Download

Run from the project folder.

```sh
mkdir -p data/raw/nhamcs data/raw/mimic
curl -fL -o data/raw/nhamcs/ed2022.zip https://ftp.cdc.gov/pub/Health_Statistics/NCHS/Datasets/NHAMCS/ed2022.zip
curl -fL -o data/raw/mimic/admissions.csv.gz https://physionet.org/files/mimic-iv-demo/2.2/hosp/admissions.csv.gz
curl -fL -o data/raw/mimic/icustays.csv.gz https://physionet.org/files/mimic-iv-demo/2.2/icu/icustays.csv.gz
sha256sum data/raw/nhamcs/ed2022.zip data/raw/mimic/admissions.csv.gz data/raw/mimic/icustays.csv.gz
```

Expected checksums:

```
a513693ed05b98bf94d2ff48b50de85afe48dd63cd7d43fb0930f914b18a9f25  data/raw/nhamcs/ed2022.zip
910b9f160ffdf1e08ea673585393f347c773ccc87d66875c627584a903ae8493  data/raw/mimic/admissions.csv.gz
e05e81aa52a3022e522b6832a898101a69b84e64c17bb344d819e458d5bc21b3  data/raw/mimic/icustays.csv.gz
```

## Which tables hold what

**Real** (as published; blanks and missing-value codes are NULL)

- `raw.nhamcs_ed`: 16,025 emergency visits.
- `raw.nhamcs_triage`: more columns of the same file for the triage desk. The number of the hospital is not stored, only one of five groups.
- `raw.mimic_icu_stay`: 128 admissions that had intensive care. A share can be above 1 (10 rows), because the
  recorded ICU out-time is after the hospital discharge.

**Derived** (computed from real values by a rule)

- `ops.patient`, `ops.ed_visit`: real visits of patients aged 16 or over, drawn onto generated days. Missing
  values are filled from a similar real visit. A filled triage level, waiting time or hospital stay is flagged in the
  `*_imputed` columns. A filled length of the emergency visit (376 of the 120-day timeline) or boarding time (406 of
  2,016 admitted visits) is not flagged. Room and leave times are simulated.
- `ops.care_phase`: care units and minutes, from admitting unit, diagnosis and stay length.
- `ops.experiment`, `ops.triage_study`, and the `dw` facts and dimensions (except `dw.dim_department`).

**Generated** (invented or simulated)

- Building: `ops.slot`, `ops.department`, `ops.room`, `ops.bed`, `dw.dim_department`.
- Resources: `ops.staff`, `ops.shift_assignment`, `ops.equipment`.
- Simulation: `ops.bed_request`, `ops.bed_assignment`, `ops.admission`, `ops.audit_log`, `ops.engine_state`.
- Triage: `ops.triage`. The nurse's level in it is real unless a person at the desk gave it, and the AI's reading is computed from real values.
- Practice: `ops.practice_answer`, `ops.practice_approval`, typed in by the people who use the page.
- Course exercises: `ops.department_risk`, `ops.department_flow`, `ops.kpi_target`.
- `ops.data_source` describes the above with row counts.

The visits come from many US hospitals, so the hospital they pass through here is virtual, and results show how
the software behaves, not a clinical benefit. No names are invented: patients are `P-00001`, staff `N-001` and
`D-001`. Generated values use the fixed seed 412 (`src/etl/generate.ts`), so every seed run gives the same data.
