import { useEffect, useState } from 'react';
import { engineFetch } from './engine';

/** Which persona version a live session would run for a cohost (engine: cohost/revision.ts, personaVersionStatus). */
export interface PersonaVersion {
  id: string;
  /** Asked for: YAPPED_PERSONA_VERSION, else the newest revision written. */
  chosen: string;
  /** What would run: v1 when the chosen revision no longer fits the persona file. */
  runs: string;
  setting: string | null;
  fellBack?: string;
}

/** Sent on window when a persona is saved in the studio (Lab.tsx), so the version lines look again. */
export const PERSONAS_CHANGED = 'yapped:personas-changed';

/**
 * Every cohost's version, from the engine. Empty until it answers (or if it cannot). Read again when a
 * persona is saved in the studio, when the window comes back into focus (an edit in another tab, or to
 * the file), and every minute: the fall-back to v1 matters at the moment an edit makes it.
 */
export function usePersonaVersions(): PersonaVersion[] {
  const [versions, setVersions] = useState<PersonaVersion[]>([]);
  useEffect(() => {
    let live = true;
    const read = () =>
      engineFetch('/api/personas/versions')
        .then((res) => (res.ok ? res.json() : null))
        .then((list: PersonaVersion[] | null) => live && Array.isArray(list) && setVersions(list))
        .catch(() => undefined);
    void read();
    window.addEventListener(PERSONAS_CHANGED, read);
    window.addEventListener('focus', read);
    const every = window.setInterval(read, 60_000);
    return () => {
      live = false;
      window.removeEventListener(PERSONAS_CHANGED, read);
      window.removeEventListener('focus', read);
      window.clearInterval(every);
    };
  }, []);
  return versions;
}

/** What the version line says: "Runs persona v2 (the newest)", "Runs persona v1 (YAPPED_PERSONA_VERSION=v1)". */
export function versionText(version: PersonaVersion): string {
  if (version.fellBack) return `Runs persona v1, not ${version.chosen}`;
  // A setting that is not a version is ignored by the session (the newest runs): said so, never given as the reason.
  const setting = version.setting?.trim() ?? '';
  const honoured = !!setting && setting.toLowerCase() === version.chosen;
  const newest = version.runs === 'v1' ? 'no revision written' : 'the newest; YAPPED_PERSONA_VERSION=v1 goes back';
  const why = honoured ? `YAPPED_PERSONA_VERSION=${setting}` : setting ? `${newest}; YAPPED_PERSONA_VERSION=${setting} is not a version and is ignored` : newest;
  return `Runs persona ${version.runs} (${why})`;
}

/** The version line under a cohost picker, and a visible warning when an edit made v2 fall back to v1. Read-only. */
export function PersonaVersionNote({ versions, personaId }: { versions: PersonaVersion[]; personaId: string }) {
  const version = versions.find((v) => v.id === personaId);
  if (!version) return null;
  return (
    <>
      <p className="today-note">{versionText(version)}.</p>
      {version.fellBack && (
        <p className="today-note bad">
          A persona edit no longer fits {version.chosen}, so sessions run v1 until the revision is updated: {version.fellBack}
        </p>
      )}
    </>
  );
}

/** How a channel's language setting reads: clean, soft, or the persona's own. */
export function languageText(language: string | undefined, channelId: string | undefined): string {
  // (A channel not saved yet has no id: its language will go in its own file, never YAPPED_LANGUAGE.)
  const where = channelId === 'main' ? 'YAPPED_LANGUAGE for the main channel' : channelId ? `"language" in channels/${channelId}.json` : '"language" in the new channel\'s file under channels/';
  if (language === 'clean') return `Language: clean, no swearing at all, not even stand-ins (a family show). Set by ${where}.`;
  if (language === 'soft') return `Language: soft, stand-in swears at most. Set by ${where}.`;
  return `Language: default, the persona's own. ${where.charAt(0).toUpperCase()}${where.slice(1)} can make it clean or soft.`;
}
