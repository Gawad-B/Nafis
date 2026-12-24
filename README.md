# Nafis: Smart Hospital Resource Management System

![The Nafis hospital in 3D at dusk, seen from the street](docs/media/hero.jpg)

BIF 412, Management and Design of Healthcare Systems. Final project, Idea 1.

A virtual 139-bed hospital that runs on a clock. Real, de-identified emergency visits flow through it. For every
patient who needs a bed the system suggests one and explains why, and a bed manager accepts it or overrides it with a
reason. You watch it in a live 3D building or in normal dashboards, and a simulation compares three ways of assigning beds.

[![A short preview of the Nafis film: the hospital from outside, the floors, a bed being moved and the dashboards](docs/media/nafis-preview.webp)](docs/media/nafis.mp4)

**[Watch the one-minute film, with sound](https://drive.google.com/file/d/1fbtvllWmLkj2iVRj9-Gp00we_0ftsGkf/view?usp=sharing)** (MP4)

| A floor, live | Infection risk zones | Moving a patient |
|---|---|---|
| ![Floor 2 cut open in 3D: rooms, beds, staff and visitors](docs/media/floor.jpg) | ![The ground floor coloured by zone: green, yellow, red, dynamic and transition](docs/media/zones.jpg) | ![A patient's bed is dragged to a free bed, and the bed manager types the reason](docs/media/move.jpg) |

| Overview | Bed queue | Simulation | Database |
|---|---|---|---|
| ![The overview dashboard: occupancy, waiting patients and trends](docs/media/overview.jpg) | ![The bed queue with a suggested bed and the reasons for it](docs/media/queue.jpg) | ![The simulation result: three methods compared](docs/media/simulation.jpg) | ![The database schema as a diagram](docs/media/database.jpg) |

## Run it

### With Docker

You only need Docker. In the project folder, start the database and the app:

```bash
docker compose up -d --build --wait
```

Then open <http://127.0.0.1:4310>. The page answers on this computer only.

The first start creates the tables, imports the data and simulates the hospital's first 35 days. On the computer it was
measured on, building took about 80 seconds and starting another 15 to 30. The very first time on a computer, Docker also
downloads Node.js, PostgreSQL and the packages, so it takes longer on a slow connection. The three experiments on the
**Simulation** page then run by themselves for about 90 seconds more; if you stop the app before they end, the next
start runs the missing ones. Later starts take a few seconds.

Stop it. The hospital is kept and continues from the same minute next time:

```bash
docker compose down
```

**Start over with a fresh hospital:** switch the demo role to **Bed manager** and press **Start again**. The hospital
goes back to Sunday 5 April 2026, 08:00. Saved experiments stay. When the patient data runs out, the hospital counts down
20 seconds and starts again by itself in the same way.

To delete the hospital, its saved experiments and everything else in the database:

```bash
docker compose down -v
```

**If port 4310 is taken**, choose another one and open that address instead (here <http://127.0.0.1:4311>):

```bash
APP_PORT=4311 docker compose up -d --build --wait
```

If the database port 5434 is taken, set `DB_PORT` in the same way. In Windows PowerShell, first run `$env:APP_PORT=4311`,
then the `docker compose` command.

**If the start fails**, this shows why:

```bash
docker compose logs app
```

Do not run the Docker app and `npm start` at the same time: they would share one database.

### For development, without Docker for the app

You need Node.js 22.12 or newer, and Docker for the database. If the Docker app is running, stop it first with
`docker compose down`.

```bash
npm install
npm run db:up        # PostgreSQL 17 in Docker, on this computer only (port 5434)
npm run db:migrate   # creates the tables
npm run db:seed      # imports the real data and builds the hospital
npm run experiment -- --demand 0.85
npm run experiment -- --demand 1.15
npm run experiment -- --demand 1
npm start            # builds the website and starts the server
```

`Ctrl+C` stops the server and `docker compose stop` stops the database. `npm run db:seed` replaces everything, saved
experiments included; a running server loads the new data and pauses the clock.

The three data files are described in [data/README.md](data/README.md), with download commands.

## A five-minute tour

1. **3D hospital** (first page). Press 0 to 3 for the floors, H for the whole building, or click a department label.
   Click a room, then a bed. Try the Waiting, Zones and Equipment colours, and Fly through.
2. Switch the demo role to **Bed manager**, open **Operations** and choose "I approve each bed". Assign a waiting patient
   from the bed queue, or move a patient to another bed by hand: drag the bed, or click it and choose the move. Beds that
   can take the patient are ringed, and a refused bed says why. **Start again** at the top brings the first morning back.
3. **Dashboards, Bed queue.** The same work as a list. Set the clock to 30 minutes per second and select a patient: the
   panel shows the priority score, the cost of the suggested bed and the alternatives. Accept one, then override one with
   a reason and find it in Recent decisions.
4. **Simulation.** The answer to "which method is better?", with confidence intervals.
5. **Zones, Layout, Quality.** Risk zoning on the floor plans, the department layout optimiser and the Six Sigma view.
   Green, yellow and red follow the course's scoring. Dynamic rooms turn red while a patient in them needs isolation, and
   transition areas are the strips and anterooms between two zones.
6. **Data and method.** What is real, what is generated, the limits, and the full schema of the database and of the warehouse.

The doctors, nurses, visitors, cars and the ambulance in the 3D view are an illustration. Where the data says something they
follow it: the nurses on duty, the people waiting in the emergency department, beds being cleaned, arrivals and discharges.
**Operations, People and traffic** turns them off. Beds, numbers and queues are always the data.

## Where things are

| Folder | What it holds |
|---|---|
| `db/migrations` | Database schema: `raw` (source data), `ops` (the hospital), `dw` (star-schema warehouse) |
| `src/core` | The hospital engine, the assignment methods, experiments, zones, layout, quality. No database or screen code |
| `src/etl` | Import of the real files, generated resources, the seed and the experiment command |
| `src/db` | Connection, saving engine events, loading |
| `src/server` | The API, the live clock and live updates |
| `src/shared` | The types that every part uses |
| `src/web` | The website: `scene` is the 3D hospital, `pages` the dashboards |
| `tests` | Automated tests (`npm test`). Those that need the database are skipped when it is not running |
| `data` | The source files, and where they come from |
| `docs` | The documents below, and the pictures and film above |

More: [design](docs/design.md), [database schema](docs/database.md), [evaluation](docs/evaluation.md).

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
- Only patients admitted through the emergency department exist, and patients under 16 are left out.
- The bed manager switch is a demo role, not a login. The server accepts connections from this computer only.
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
