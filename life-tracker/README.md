# Life Tracker

A personal tracker for habits, study (with a Pomodoro timer), courses with their exams and tasks, gym and money. It scores every week against your own goals and tells you what to fix next.
It is a web app that installs like a normal app on Android and Windows, works without internet, and syncs your devices when they are online.

Plain HTML, CSS and JavaScript. No framework, no build step, no server to run.

## 1. Put it online (once)

1. On GitHub, create a **public** repo named `life-tracker`: <https://github.com/new?name=life-tracker&visibility=public>
2. On the new repo's page choose **uploading an existing file**, drag in every file from this folder, then **Commit changes**.
3. Open **Settings > Pages**. Under Source choose **Deploy from a branch**, set the branch to **main**, then **Save**.
4. After a minute or two the app is at `https://YOUR-USERNAME.github.io/life-tracker/`.

The code is public. Your entries are not: they are never part of this repo.

## 2. Install it

Open that address in Chrome (phone) or Edge/Chrome (laptop) and press **Install** in the app. If the button is not there, use the browser menu: *Add to Home screen* or *Install app*.
Wait for the message "This app now opens without internet".

## 3. Sync your devices

In the app open **Goals > Sync phone and laptop** and follow the three steps. They create a **private** repo named `life-tracker-data` and a token that can reach only that repo.
Make one token per device. If you lose a device, delete its token on GitHub and the other one keeps working.
Never paste a token into a chat, a screenshot or this repo.

The app syncs while it is open: when you start it, about 20 seconds after a change, when you leave it, and when the internet comes back.

## 4. Bring your old data

In the online tracker: **Goals > Download my data**. In this app: **Goals > Import a file**. Do it on one device; sync brings it to the other.

## 5. Courses

Every course in the **Study** tab opens and holds its own exams and tasks. The one with the nearest deadline comes first. The courses in `courses.js` are there from the start; exams, tasks and dates are yours to add.

What the app keeps up by itself:

- The ring of a course: how many of its exams and tasks are done. An exam counts as done after its day.
- The week of the semester, once you have entered the first day of class.
- The hours of study, when you start the timer in a course or type `logic design 1h30`. A course shares its hours with the study habit of the same name, so Calculus 2 and the habit Calculus show one number.

**Import from iLearn** fills courses in: copy the request, paste it into a chat with Claude, then paste the answer back. It goes straight into the app on this device, and importing again never undoes a tick. The app cannot read iLearn by itself, and it never needs your school password.

## 6. Gym

Add an exercise once per kind of workout. After that it is there every time with your last numbers, and one tap on **Add set** logs a set. The first set starts the workout, and every change is saved at once.
**Exercise progress** shows weight, reps, sets or total kg over time. Tap a workout in the chart to see its sets.

## How it works

```mermaid
flowchart LR
  tap[Tap or quick add] --> store[(store.js: IndexedDB on the device)]
  store --> screens[app.js: screens]
  store <-->|only when online| sync[sync.js]
  sync <--> hub[(private GitHub repo: one JSON file per month, plus tasks, courses, exercises)]
```

- **Local first.** The app reads and writes only the database on the device, so it never waits for a network. Sync is a separate step.
- **Cells.** Every value is stored as `key -> value + time of the change`, for example `2026-12/days/2026-12-24/sleep -> 7`. Two copies are merged by keeping the newer time for each key. The order of merging does not matter, so all devices end up equal. This is a *last-write-wins map*, a simple CRDT.
- **Why one cell per field.** If the phone logs sleep and the laptop logs study for the same day while both are offline, both stay. With one record per day, one of them would be lost.
- **Safe writes.** GitHub accepts a new version of a file only with the id (sha) of the version we read. If another device was faster it answers 409, and the app reads, merges and tries again. This is *optimistic concurrency control*.
- **Offline start.** `sw.js` keeps a copy of the app's files, so the browser can open it with no connection.

| File | Job |
| --- | --- |
| `courses.js` | The courses a new copy starts with. Public, like all the code |
| `logic.js` | Dates, weekly score, quick-add reader. No page, no storage |
| `store.js` | Storage on the device, merging |
| `sync.js` | GitHub sync |
| `app.js`, `index.html`, `style.css` | Screens |
| `sw.js`, `manifest.webmanifest`, icons | Offline start and installing |
| `tests.js` | Tests: `node --test tests.js` |

## Change something

1. Edit the files and run `node --test tests.js`.
2. Raise `VERSION` in `sw.js`, or devices keep the old files.
3. Upload the changed files. A device downloads them when it next opens the app online, and uses them from the open after that.

Limits: alarms (Pomodoro, rest between sets) sound only while the app is open and the screen is on. When two devices change the *same* field while apart, the later change wins. The font is Familjen Grotesk (SIL Open Font License, see `font-license.txt`).
