/** UI-R6: how long a request has waited on the user: "Waiting under a minute", "Waiting 3 min", "Waiting 1 h 12 min". */
export function waitingWords(since: string, now: number): string {
  const minutes = Math.floor(Math.max(0, now - Date.parse(since)) / 60_000);
  if (!Number.isFinite(minutes) || minutes < 1) return 'Waiting under a minute';
  if (minutes < 60) return `Waiting ${minutes} min`;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return `Waiting ${h} h${m ? ` ${m} min` : ''}`;
}
