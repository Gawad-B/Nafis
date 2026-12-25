# Nafis: Smart Hospital Resource Management System

![The Nafis hospital in 3D at dusk, seen from the street](docs/media/hero.jpg)

BIF 412, Management and Design of Healthcare Systems. Two final projects joined in one hospital:

- **Idea 1, Smart Hospital Resource Management** (Nafis): the hospital, its beds, staff and equipment, the 3D building and the dashboards.
- **Idea 3, Human–AI Collaboration**: the triage desk, the AI's second reading, the control over that AI, the practice experiment and the study of both ideas together.

A virtual 139-bed hospital runs on a clock. Real, de-identified emergency visits flow through it. At the door a nurse gives each patient
a triage level, the AI may argue for more urgency, and the nurse, not the AI, decides. With nobody at the desk the nurse is simulated. That level then decides who gets a doctor and a bed first. For every
patient who needs a bed the system suggests one and explains why, and a bed manager or the clinical lead accepts it or overrides it with a reason.

| The nurse chooses, then the AI argues | The same desk inside the 3D hospital | The whole hospital by urgency |
|---|---|---|
| ![The triage page: the nurse chose level 3, the AI argues for level 2 and gives its reasons](docs/media/triage.jpg) | ![The Operations panel in the 3D hospital with a patient at the triage desk and the AI's warning, beside the triage room](docs/media/triage-3d.jpg) | ![The 3D hospital with see-through walls and beds coloured by triage level](docs/media/urgency.jpg) |

| The AI tested on real visits | A broken AI loses its voice | How often the level was wrong |
|---|---|---|
| ![Charts: critical patients overlooked by nurses alone and with the AI](docs/media/ai-test.jpg) | ![The AI control page: the watch has silenced the AI after a sensor was broken on purpose](docs/media/ai-control.jpg) | ![The Quality page, part AI triage: wrong levels with the nurse alone and in the end](docs/media/quality-triage.jpg) |

**What we found.** On real visits the AI's warnings would cut the critical patients whom nurses overlooked from 37% to 25%, if every warning were accepted. In the
running hospital those patients reach a doctor 28 minutes sooner. But intensive care is full, so better triage only changes who waits for a bed: it makes none. That
is why the two ideas belong together. The numbers, their limits and how to repeat them: [docs/triage.md](docs/triage.md).

[![A short preview of the Nafis film: the hospital from outside, the floors, the AI's warning, the triage desk in 3D and a bed being moved](docs/media/nafis-preview.webp)](https://drive.google.com/file/d/1fbtvllWmLkj2iVRj9-Gp00we_0ftsGkf/view?usp=sharing)

**[Watch the film, under two minutes, with sound](https://drive.google.com/file/d/1fbtvllWmLkj2iVRj9-Gp00we_0ftsGkf/view?usp=sharing)** (MP4)

| A floor, live | Infection risk zones | Moving a patient |
|---|---|---|
| ![Floor 2 cut open in 3D: rooms, beds, staff and visitors](docs/media/floor.jpg) | ![The ground floor coloured by zone: green, yellow, red, dynamic and transition](docs/media/zones.jpg) | ![A patient's bed is dragged to a free bed, and the bed manager types the reason](docs/media/move.jpg) |

| Overview | Bed queue | Simulation | Database |
|---|---|---|---|
| ![The overview dashboard: occupancy, waiting patients and trends](docs/media/overview.jpg) | ![The bed queue with a suggested bed and the reasons for it](docs/media/queue.jpg) | ![The simulation result: three methods compared](docs/media/simulation.jpg) | ![The database schema as a diagram](docs/media/database.jpg) |

## Run it

### In one step, without Docker

You need Node.js 22.12 or newer and an installed PostgreSQL (14 or newer). In the project folder, the first time:

```powershell
npm install
```

Then, every time:

```powershell
npm run hospital
```

Open <http://localhost:4310>. The first start creates everything and takes about 15 seconds. The studies on the **AI control** and **Simulation** pages then run by
themselves for one to two minutes. Later starts keep the hospital as it was.

If it is already running, the command says so and changes nothing: just open the address.

This uses the programs of the installed PostgreSQL but not its databases: the project has a private database of its own in the folder `.database`, on port 5436, for this computer only.
`Ctrl+C` stops the server. This stops the database:

```powershell
npm run db:stop
```

**Start over with a fresh hospital:** switch the demo role to **Bed manager** (or **Clinical lead**) and press **Start again**. The hospital goes back to Sunday 5 April 2026, 08:00. Saved studies
and practice answers stay. When the patient data runs out, the hospital counts down 20 seconds and starts again by itself in the same way.

**If port 4310 or 5436 is taken**, choose others first:

```powershell
$env:PORT=4311; $env:DB_PORT=5437; npm run hospital
```

### With Docker

You need Docker with Compose. This version was tried in Docker on Linux.

```bash
docker compose up -d --build --wait
```

Then open <http://127.0.0.1:4310>. `docker compose down` stops it and keeps the hospital, `docker compose down -v` deletes it, and `docker compose logs app` shows why a start failed. Do not run
Docker and `npm run hospital` at the same time: they use the same ports. If one is taken, set `APP_PORT` or `DB_PORT` first.

**If you ran Nafis in Docker before the triage desk was added**, stop that copy first, because it uses the same port: `docker compose -p smart-hospital down`. Its hospital
is kept, but it holds no triage data, so this version makes a new one beside it.

### Single steps and checks

| Command | What it does |
|---|---|
| `npm run db:start`, `npm run db:migrate`, `npm run db:seed` | The private database, its tables, and a new hospital. The seed replaces everything, saved studies included |
| `npm start` | Builds the website and starts the server |
| `npm run test:parts` | All tests, in parts at the same time: about half a minute. `npm test` runs them one after the other |
| `npm run experiment -- --demand 1` | The comparison of three ways of assigning beds |
| `npm run triage:train` | Trains the AI again and tests it on hospitals it never saw |
| `npm run triage:study -- --replicates 200` | The hospital with and without the AI |
| `npm run triage:why` | Why critical patients as a whole wait longer when every warning is accepted |
| `npm run triage:beds` | What one or two more intensive care beds would change, with and without the AI |
| `npm run triage:cost` | What the AI costs over five years, and for each critical patient noticed |
| `npm run triage:watch` | How fast the watch notices a broken AI |

The three data files are described in [data/README.md](data/README.md), with download commands.

## A five-minute tour

1. **3D hospital** (first page). Press **Urgency**: every patient has the colour of the triage level, and a violet ring marks those whom a warning made more urgent.
2. Switch the demo role to **Bed manager** and press **Start again**, so that everybody sees the same patients. Then switch to **Triage nurse**, open **Triage** and press
   **Take the desk**. The clock waits for you. Choose level 3 for each patient: soon after 10:00 the AI objects for the first time, to an 82-year-old man with a blood pressure of 82. Accept, or
   keep your level with a reason. Then you see what became of the real patient.
   The same work can be done in the 3D hospital, under **Operations**, part **Triage**.
3. Press **Hand back to the duty nurse**, switch to **Clinical lead** and open **AI control**. Break the oxygen sensor on purpose, set the clock to 60 and watch the AI lose its voice after a virtual day or two. **Test on real
   visits** says how good the AI is, **Effect on the hospital** what it changes.
4. Open a raised patient on the **Patients** page. The story of the triage is there, step by step.
5. **Practice.** Twelve real patients, with the AI before or after your own choice.

And the hospital around it:

6. **3D hospital.** Press 0 to 3 for the floors, H for the whole building, or click a department label. Click a room, then a bed. Click the triage room on the ground floor. Try the Waiting, Zones and
   Equipment colours, and Fly through.
7. As **Bed manager** or **Clinical lead** open **Operations** and choose "I approve each bed". Assign a waiting patient
   from the bed queue, or move a patient to another bed by hand: drag the bed, or click it and choose the move. Beds that
   can take the patient are ringed, and a refused bed says why. **Start again** at the top brings the first morning back.
8. **Dashboards, Bed queue.** The same work as a list. Set the clock to 30 minutes per second and select a patient: the
   panel shows the priority score, the cost of the suggested bed and the alternatives. Accept one, then override one with
   a reason and find it in Recent decisions.
9. **Simulation.** The answer to "which method is better?", with confidence intervals. The part **AI triage** asks the same about the AI's second reading.
10. **Zones, Layout, Quality.** Risk zoning on the floor plans, the department layout optimiser and the Six Sigma view.
   Green, yellow and red follow the course's scoring. Dynamic rooms turn red while a patient in them needs isolation, and
   transition areas are the strips and anterooms between two zones. Zones and Layout also show where the triaged patients went, and
   Quality has a part **AI triage**: how often the level was wrong, with the nurse alone and in the end.
11. **Data and method.** What is real, what is generated, how a patient is triaged, the limits, and the full schema of the database and of the warehouse.

The doctors, nurses, visitors, cars and the ambulance in the 3D view are an illustration. Where the data says something they
follow it: the nurses on duty, the people waiting in the emergency department, beds being cleaned, arrivals and discharges.
**Operations, People and traffic** turns them off. Beds, numbers and queues are always the data.

## Where things are

| Folder | What it holds |
|---|---|
| `db/migrations` | Database schema: `raw` (source data), `ops` (the hospital), `dw` (star-schema warehouse) |
| `src/core` | The hospital engine, the assignment methods, experiments, zones, layout, quality. No database or screen code |
| `src/core/triage` | The rules of the desk, the AI, its training and test, the watch, the study and the practice cases |
| `src/etl` | Import of the real files, generated resources, the seed and the commands above |
| `scripts` | The one-step start, the private database and the tests in parts |
| `src/db` | Connection, saving engine events, loading |
| `src/server` | The API, the live clock and live updates |
| `src/shared` | The types that every part uses |
| `src/web` | The website: `scene` is the 3D hospital, `pages` the dashboards |
| `tests` | Automated tests (`npm test`). Those that need the database are skipped when it is not running |
| `data` | The source files, and where they come from |
| `docs` | The documents below, and the pictures above |

More: [triage](docs/triage.md), [design](docs/design.md), [database schema](docs/database.md), [evaluation](docs/evaluation.md).

## Tools, and why

| Tool | Why |
|---|---|
| TypeScript | One language for the simulation, the server and the screens |
| PostgreSQL 17 | Holds all data. It also enforces the key rules itself, for example that no bed can hold two patients at once |
| Three.js | The 3D hospital, drawn from the rooms and beds in the database |
| React, Vite | The dashboard screens and the build |
| Fastify | The API and live updates |

Tools from the reference videos that were left out: **Revit** supplied a finished building model there; here the building is
drawn from the database, and Revit does not run on Linux. **Higgsfield** makes pictures and films in advance, which cannot change
with live data. **Blender** is for modelling by hand; here the rooms, beds, people and cars are built in code, so they can follow
the database and stay light enough for a laptop. Only surfaces, sky and plants come from photographs (see the credits).

## Limits

- It is a virtual hospital. The visits come from many US hospitals (CDC survey, 2022), so no real hospital is described.
- The building, staff, equipment, risk scores and calendar are generated. The website labels them.
- Every patient comes through the emergency department: there are no planned admissions. Patients under 16 are left out.
- The roles (triage nurse, bed manager, clinical lead) are demo roles, not a login. The clinical lead may do everything the other two can. The server accepts connections from this computer only.
- The AI was tested on real visits, but only on United States ones and only on paper. It must not be used for care.
- The results show how the software behaves. They are not evidence of a clinical benefit.

## Data credits

- National Center for Health Statistics. National Hospital Ambulatory Medical Care Survey, 2022 emergency department
  public-use file. Used for statistical analysis only.
- Johnson, A., Bulgarelli, L., Pollard, T., Horng, S., Celi, L. A., & Mark, R. (2023). MIMIC-IV Clinical Database Demo
  (version 2.2). PhysioNet. RRID:SCR_007345. <https://doi.org/10.13026/dp1f-ex47>.
  [Open Database License 1.0](https://opendatacommons.org/licenses/odbl/1-0/).

## Picture credits

The photographed surfaces, the sky and the plants of the 3D view are from [Poly Haven](https://polyhaven.com), licence CC0 1.0
(public domain). Each file and its author: [src/web/scene/assets/CREDITS.md](src/web/scene/assets/CREDITS.md).
