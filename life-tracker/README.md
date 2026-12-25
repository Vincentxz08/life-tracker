# Life Tracker

A personal tracker for how you spend your 24 hours, daily to-dos, habits, study (with a Pomodoro timer), courses with their exams and tasks, gym and money. It scores every week against your own goals and tells you what to fix next.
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

## 5. Your 24 hours

The bar at the top of the **Today** tab runs from 00 to 24 and shows what the day went to: sleep, class, study, gym, meals and other. The part of today that is still ahead is lighter.

What fills in by itself:

- Study, from the timer, with the real start and end.
- Gym, from the first set you log to the last one.
- Classes, once you set one to repeat every week. A class in a semester with a first day of class ends with that semester.

The rest takes one tap on an empty part of the bar, or one line in quick add: `sleep 23:30-7, class 8-12, lunch 12-12:30`. Tap a coloured part to change or delete it.

- A night belongs to the day you wake up. Everything else belongs to the day it starts.
- Study and sleep on the bar are the same hours as in your habits, so nothing is counted twice. Hours you logged without a time wait under **No time yet** until you give them one.
- The arrows and the days at the top of the page show the bar of an earlier day.

## 6. To-do and habits

The **To-do** list on the Today tab is for everything besides study. Type a line and press Add. Words like `tomorrow`, `28 dec` or `every sunday` set the date, and Indonesian works too: `besok`, `tiap hari`, `tiap minggu`.

- What you did not finish moves along to the next day by itself.
- A to-do can come back every day, week or month. Tick it, and the next one is planned.
- The Week tab counts what you ticked but does not score it, because many tiny to-dos would beat one big one. Something you want to be scored on belongs in the habits: **Goals > Add habit**.

There are no reminders. The list shows when you open the app.

## 7. Courses

Every course in the **Study** tab opens and holds its own exams and tasks. The one with the nearest deadline comes first. The courses in `courses.js` are there from the start; exams, tasks and dates are yours to add.

What the app keeps up by itself:

- The ring of a course: how many of its exams and tasks are done. An exam counts as done after its day.
- The week of the semester, once you have entered the first day of class.
- The hours of study, when you start the timer in a course or type `logic design 1h30`. A course shares its hours with the study habit of the same name, so Calculus 2 and the habit Calculus show one number.

**Import from iLearn** fills courses in: copy the request, paste it into a chat with Claude, then paste the answer back. It goes straight into the app on this device, and importing again never undoes a tick. The app cannot read iLearn by itself, and it never needs your school password.

## 8. Gym

Add an exercise once per kind of workout. After that it is there every time with your last numbers, and one tap on **Add set** logs a set. The first set starts the workout, and every change is saved at once.
**Exercise progress** shows weight, reps, sets or total kg over time. Tap a workout in the chart to see its sets.

## How it works

```mermaid
flowchart LR
  tap[Tap or quick add] --> store[(store.js: IndexedDB on the device)]
  store --> screens[app.js: screens]
  store <-->|only when online| sync[sync.js]
  sync <--> hub[(private GitHub repo: for each month one JSON file with the days, one with the to-dos and one with the 24 hours, plus tasks, courses, exercises)]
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

To change the app's icon, save the new pictures under **new file names** and use those names in `manifest.webmanifest`, `index.html` and `sw.js`. Chrome compares the names, not the pictures, so a new picture under an old name never reaches an installed app. After the update, choose **Review app update** in the installed app's ⋮ menu, or uninstall the app and install it again. Uninstalling keeps your entries unless you tick *Also delete data*, but download a backup first.

Buttons move when you tap them. If the phone or laptop is set to show fewer animations, the app shows none.

Limits: alarms (Pomodoro, rest between sets) sound only while the app is open and the screen is on. When two devices change the *same* field while apart, the later change wins. The font is Familjen Grotesk (SIL Open Font License, see `font-license.txt`).
