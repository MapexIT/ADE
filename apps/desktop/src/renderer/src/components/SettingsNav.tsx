import { cx } from '@ade/ui';
import type { LucideIcon } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';

export interface SettingsSection {
  id: string;
  label: string;
  icon: LucideIcon;
}

const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/**
 * Settings as one column with a list of its sections on the left. The list follows the scroll (the section at the
 * top is marked current) and a click moves to a section and focuses it, so keyboard users land there too.
 */
export function SettingsLayout({ sections, children }: { sections: SettingsSection[]; children: ReactNode }) {
  const [current, setCurrent] = useState(sections[0]?.id ?? '');
  const ref = useRef<HTMLDivElement>(null);
  const ids = sections.map((s) => s.id).join(' ');
  useEffect(() => {
    const root = ref.current?.closest<HTMLElement>('[data-modal-body]');
    if (!root) return;
    const onScroll = () => {
      const list = ids.split(' ');
      const line = root.getBoundingClientRect().top + 32;
      let found = list[0] ?? '';
      for (const id of list) {
        const el = document.getElementById(id);
        if (el && el.getBoundingClientRect().top <= line) found = id;
      }
      // The last sections may be too short to reach the top: at the end, the last one is current.
      if (root.scrollTop > 0 && root.scrollTop + root.clientHeight >= root.scrollHeight - 2) found = list[list.length - 1] ?? found;
      setCurrent(found);
    };
    onScroll();
    root.addEventListener('scroll', onScroll, { passive: true });
    return () => root.removeEventListener('scroll', onScroll);
  }, [ids]);
  const go = (id: string) => {
    const el = document.getElementById(id);
    if (!el) return;
    el.scrollIntoView({ behavior: reducedMotion() ? 'auto' : 'smooth', block: 'start' });
    el.focus({ preventScroll: true });
    setCurrent(id);
  };
  return (
    <div ref={ref} className="flex gap-6">
      <nav aria-label="Settings sections" className="sticky top-0 hidden w-48 shrink-0 self-start md:block">
        <ul className="m-0 flex list-none flex-col gap-0.5 p-0">
          {sections.map(({ id, label, icon: Icon }) => (
            <li key={id}>
              <button
                type="button"
                onClick={() => go(id)}
                aria-current={current === id ? 'location' : undefined}
                className={cx(
                  'flex min-h-9 w-full items-center gap-2 rounded-[var(--radius-small)] px-2 text-left text-[13px] transition-colors duration-[var(--motion)] ease-[var(--ease)] motion-reduce:transition-none',
                  'focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-accent',
                  current === id ? 'bg-accent-tint font-semibold text-ink' : 'text-ink-muted hover:bg-surface-raised hover:text-ink',
                )}
              >
                <Icon className={cx('size-4 shrink-0', current === id && 'text-accent-soft')} aria-hidden="true" />
                <span className="min-w-0 truncate">{label}</span>
              </button>
            </li>
          ))}
        </ul>
      </nav>
      <div className="flex min-w-0 flex-1 flex-col gap-8">{children}</div>
    </div>
  );
}

/** One section of Settings, the target of its entry in the section list. */
export function SettingsPart({ id, children }: { id: string; children: ReactNode }) {
  return (
    <div id={id} tabIndex={-1} className="flex scroll-mt-1 flex-col gap-3 outline-none">
      {children}
    </div>
  );
}
