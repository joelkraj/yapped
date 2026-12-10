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
