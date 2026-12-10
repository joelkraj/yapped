# The day, prepared by itself

Each morning the engine prepares the day on its own: four games and tonight's stream plan. When you sit
down, Today already shows them, with "Prepared 06:00" or the reason it was not prepared.

## What runs, in order

1. **The pair record** is made again from the recordings (free).
2. **Topics**: the public feeds in `config/stream-sources.json` are read (free). With the producer's model
   on, this week's topics are also looked up again, but only when the ones on file are older than a day
   and a half (one paid search).
3. **Games**: four challenges for the day, one or two on this week's topics and the rest evergreen, in
   different formats. With the producer's model on, it writes the briefs and up to two new decks (paid,
   about one call per game). A batch already made for the day is kept; pressing Prepare with the model
   by hand makes a new one.
4. **Stream plan**: tonight's plan is made, or refreshed with your edits kept. With the model on, the
   plan is sharpened and up to three videos of the react part are read for Gremlin (paid), when those
   steps are installed and turned on.

A step that fails is one line saying why, and the rest still run. Every paid step goes through the
language models budget (`YAPPED_BUDGET_MODELS_DAY`, $10 a day by default). When that budget is spent,
the step falls back to the plain rules and the sheet says so. What the prep spent is written at the
bottom: dollars, plus a count of calls whose cost the service did not report (never shown as $0).

The result is kept in `projects/_stream/prep/<day>.json`.

## When it runs

- **By itself**, while the engine is running, once a day at `YAPPED_PREP_AT` (06:00 by default). If the
  engine starts after that time and the day was not prepared yet, it prepares about 20 seconds after
  the engine starts. `YAPPED_PREP_AT=off` turns this off; `YAPPED_PREP_AT=07:30` moves it.
- **By hand**: `pnpm day` (add `--free` for the free steps only, `--model` to ask for the paid steps and
  stop first if the budget is spent, `--tomorrow` to prepare tomorrow the night before, `--minutes 120`
  for the stream's length). Or Today's Prepare button.

The paid steps run by default whenever a language-model key is set. `YAPPED_SHOWRUNNER_MODEL=off`
makes every prep free. `YAPPED_VIDEO_READ=off` stops the video reads, `YAPPED_STREAM_MODEL=off` stops
the sharpening.

If the engine was not running at the prep time, Today says "Not prepared: the engine was not running at
06:00". Press Prepare, or start the engine at login so it is always running.

## Start the engine when you log in (Windows)

Run this once in a Command Prompt, with the folder you run Yapped from:

```
schtasks /Create /TN "Yapped engine" /SC ONLOGON /RL LIMITED /TR "cmd /c cd /d \"C:\Users\Yeyian PC\yapped\" && pnpm engine:forever"
```

The engine then starts each time you log in, and is started again if it crashes. To remove it:
`schtasks /Delete /TN "Yapped engine" /F`.

### If the computer sleeps overnight

A task can wake the computer a few minutes before the prep time and prepare the day without the engine.
Run this once in PowerShell (change the folder and the time if yours differ):

```
$action = New-ScheduledTaskAction -Execute "cmd.exe" -Argument '/c cd /d "C:\Users\Yeyian PC\yapped" && pnpm day'
$trigger = New-ScheduledTaskTrigger -Daily -At 5:55am
$settings = New-ScheduledTaskSettingsSet -WakeToRun -StartWhenAvailable
Register-ScheduledTask -TaskName "Yapped day" -Action $action -Trigger $trigger -Settings $settings
```

`pnpm day` writes the same file, so the engine does not prepare the day again when it starts later. For
the wake to work, "Allow wake timers" must be on in the power plan (Control Panel, Power Options, Change
plan settings, Change advanced power settings, Sleep). To remove it:
`Unregister-ScheduledTask -TaskName "Yapped day" -Confirm:$false`.

The same with `schtasks`, in a Command Prompt (this one runs at 06:30; put your own folder in):

```
schtasks /Create /SC DAILY /ST 06:30 /TN YappedPrep /TR "cmd /c cd /d \"C:\Users\Yeyian PC\yapped\" && pnpm day"
```

`schtasks` cannot ask for the wake itself. For a PC that sleeps, open Task Scheduler, find **YappedPrep**,
Properties, Conditions, and tick **Wake the computer to run this task**. To remove it:
`schtasks /Delete /TN YappedPrep /F`.

## The day, from start to stream

1. **Start the engine** from the one folder you run Yapped from (the main checkout, where `.env` and your
   recordings are; see "Where to run" in `docs/STUDIO-STATUS.md`): `pnpm start`, or `pnpm engine:forever`
   to have it started again after a crash. Its first three lines say which folder, which projects folder
   and whether a `.env` was found there. Nothing else it prints goes to that window's normal output.
2. **The day prepares itself** at 06:00 (above). Today shows "Prepared 06:00", the four games with the
   producer's hints for each Short (the hook for the first two seconds, the item to bring the heat on, the
   payoff to land, what Gremlin will needle you about, one true callback, the likely clips), tonight's
   plan, the score between you and Gremlin, and what costs money today.
3. **Check:** `pnpm ready`. It ends with "Tonight can be recorded" and "Tonight can be streamed", yes or no
   and why, and lists what costs money against the budget and which keys are missing (names only). It
   spends nothing.
4. **Record the four games.** Record each from Today as before. Each Short that clears the bar has its
   words written when it is made. With the main channel's autopilot on at four a day (09:00, 13:00, 17:00
   and 21:00: `autopost` and `posting.times` in `channels/main.json`, or the Publish tab; the copy in the
   repository still says off, three a day), autopilot posts the game kept whole and its parts, and great
   moments, never below the bar and never twice to one account, and the publish keeper sends them without
   the Publish tab open, after its own read-only account check with Upload-Post. `pnpm ready` says the
   keeper's state.
5. **Stream.** On Today read the plan, change what you like, and press "Make tonight's show" (or "Make a
   run-through show" first, which is never streamed). In the studio go to Live: the stream desk is there.
   Arm the show, open the camera window and the watch window, and click the watch window once to arm its
   sound. In OBS pick the **Yapped 2** collection. Press Start Streaming yourself: nothing streams by
   itself. Work down the desk: each item goes to the watch window and the scene goes to React; Space plays
   and pauses, and Gremlin comes in on the pause; Right is the next item. If Gremlin's voice drops, the
   desk says you are solo and the stream carries on. End the show on the desk; stop the stream in OBS.
6. **After.** The recording is cut as a show's recording is. `GET /api/stream/chapters` gives the chapter
   lines. Tomorrow's Today offers last night's lines as callbacks to keep, and the games Gremlin disputes
   for your ruling.

## Screens

OBS captures two studio windows by their titles: "Yapped camera - Google Chrome" and "Yapped watch -
Google Chrome". While OBS captures them, neither may be minimised or covered by another window (a covered
window can come out black or frozen). Never rename them.

**One monitor.** The studio with the stream desk takes the screen. Put the camera window and the watch
window at the right-hand edge, side by side or one above the other, at their own size, and keep the studio
narrower so it never covers them. OBS stays behind everything: you start and stop the stream in it and
otherwise leave it alone. Use the desk's keys rather than clicking into the watch window.

**Two or more monitors.** The studio and the stream desk on the main monitor, where you look. The camera
window and the watch window on the second monitor, open and uncovered, with nothing on top of them. OBS on
the second monitor too, or a third, behind those two windows.
