import { PAGES } from '../lib/pages.ts';
import { useOwnPages } from '../lib/own-pages.ts';
import { Field, inputClass } from './Modal.tsx';

/** PL-20: Settings > General, the page ADE opens at start-up. Saved with the dialog's Save button. */
export function HomePageSetting({ value, onChange }: { value: string; onChange: (next: string) => void }) {
  const own = useOwnPages((o) => o.pages);
  return (
    <Field label="Home page" htmlFor="set-home-page" hint="The page ADE opens when it starts. A small house marks it in the top bar. If you delete your page that is the home page, ADE opens Sessions.">
      <select id="set-home-page" value={value} onChange={(e) => onChange(e.target.value)} className={inputClass}>
        <optgroup label="ADE pages">
          {PAGES.map((p) => (
            <option key={p.tab} value={p.tab}>
              {p.title}
            </option>
          ))}
        </optgroup>
        {own.length ? (
          <optgroup label="Your pages">
            {own.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </optgroup>
        ) : null}
      </select>
    </Field>
  );
}
