# First contact with the real things, one step at a time

Everything in the studio has been proved with fixtures and stand-ins only: no real camera, OBS, YouTube
player, stream, Restream chat or Upload-Post has met it yet. This ladder meets them one at a time, cheapest
and safest first. Do each step only when the one before it went as it says.

Before step 1: run Yapped from the one folder you always use (the main checkout, with your `.env`), start
the engine (`pnpm start`) and run `pnpm ready`. Work through what it lists until "Tonight can be
recorded: yes."

**If a step does not show what it says:** stop there. Send Claude what you saw, a screenshot if it helps,
and the file `projects/_logs/crash.log` from the folder you run from (it may not exist; say so if not).
Do not go on to the next step.

1. **Record only, with OBS and both windows in the React scene.**
   In OBS pick the **Yapped 2** scene collection (import `config/obs/Yapped-2.json` once if it is not
   there: Scene Collection, Import; make it first with `pnpm --filter @yapped/engine obs-collection`). In
   the studio, on Today, press "Make a run-through show" (a run-through is never streamed), go to Live,
   open the camera window and the watch window from the stream desk, and leave both uncovered. Switch OBS
   to the **Yapped React** scene and press Start Recording in OBS (not Start Streaming). Record a minute,
   then Stop Recording.
   **You should see:** in OBS's preview, the program page over everything, your camera in the small hole
   at the top right, and the watch window in the large hole on the left; the recording file plays back
   with both windows and your voice, and nothing went out to any stream.

2. **A clip with sound in the watch window.**
   Still in the run-through show, click the watch window once ("Click once to arm sound"), then put a
   YouTube item of the react part on from the desk and press Space. Wear headphones.
   **You should see:** the clip plays in the watch window and in OBS's preview of Yapped React, you hear it
   in the headphones and OBS's mixer moves on "Studio sound", the desk says how long it has played, and
   Space pauses it. If it says the video cannot be played, try the studio at `http://localhost:4747`
   instead of `127.0.0.1`; some videos never play outside YouTube and need "Open on YouTube". Note whether
   an advert appeared.

3. **A private stream to one destination.**
   In Restream, switch on one destination only and set its stream to private or unlisted there. In the
   studio make tonight's show from the plan, arm it, run the broadcast check, then press Start Streaming in
   OBS yourself. Stream two minutes with one item and one pause, end the show on the desk, and press Stop
   Streaming in OBS.
   **You should see:** the private stream on that destination shows the program, the React scene when the
   item was on, your camera and Gremlin's voice, and it stopped when you pressed Stop Streaming. Nothing
   started or stopped the stream except you.

4. **Restream chat being read.**
   Make the Restream app at developers.restream.io with the redirect address the studio shows, put
   `RESTREAM_CLIENT_ID` and `RESTREAM_CLIENT_SECRET` in `.env`, restart the engine, and press "Sign in to
   Restream" in the studio. Run step 3 again and type a line in the private stream's chat from your phone.
   **You should see:** `pnpm ready` no longer says "Chat will not be read", the desk says "Chat: reading",
   your phone's line appears on the desk within a few seconds, and Gremlin can answer it when you pick it.

5. **The account check, which arms the keeper.**
   In the Publish tab press Check accounts (or `pnpm --filter @yapped/engine publish-discover --record`).
   It only reads from Upload-Post. (The keeper would also run this itself before its first post.)
   **You should see:** each profile with the accounts it can post to, connected or not; `pnpm ready` says
   "Keeper on"; nothing was posted.

6. **One private upload.**
   Pick one Short you have watched and like, and post it with "test" (private, to TikTok and YouTube only)
   from the Publish tab.
   **You should see:** the post goes from waiting to done in the Publish tab within a few minutes, with the
   Publish tab closed for part of that time; on TikTok and YouTube it is private, with the words from its
   review card; it is posted once to each account, not twice.

7. **One real long recording through the long path.**
   Record a run-through show of at least 30 minutes with a react part, a posts part and a game, end it on
   the desk, and let it be cut (it happens by itself; or `POST /api/sessions/<id>/produce`).
   **You should see:** the cut finishes in the Review tab with archive chapters, segment videos and the
   game's Shorts, none of which shows a clip someone else made; `GET /api/stream/chapters?show=<id>` gives
   chapter lines that match when each part and item began.

After step 7, the day is yours to run as `docs/studio/day.md` says.
