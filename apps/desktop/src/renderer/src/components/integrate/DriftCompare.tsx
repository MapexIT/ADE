import { useEffect, useState } from 'react';
import { Button, Waiting } from '@ade/ui';
import type { DriftFinding, DriftPiece, DriftPieces } from '@ade/contracts';
import { DRIFT_WORDS } from '@ade/session-core';
import { host } from '../../lib/bridge.ts';
import { languageOf } from '../../lib/format.ts';
import { EDITOR_OPTIONS } from '../../lib/monaco.ts';
import { attempt } from '../../lib/store.ts';
import { Modal } from '../Modal.tsx';
import { SafeDiffEditor } from '../SafeDiffEditor.tsx';
import { SessionLabel } from '../SessionMark.tsx';

function PieceHeading({ piece, sessionId }: { piece: DriftPiece; sessionId: string | null }) {
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-[12px]">
      {sessionId ? <SessionLabel sessionId={sessionId} fallback={piece.title} className="font-semibold text-ink" /> : <span className="font-semibold text-ink">{piece.title}</span>}
      {piece.path ? (
        <span className="min-w-0 font-mono break-all text-ink-muted">
          {piece.path}
          {piece.line ? ` · line ${piece.line}` : ''}
        </span>
      ) : null}
    </div>
  );
}

/**
 * PL-12 Compare: the two pieces of one finding as a read-only diff of one against the other (left side A, right side
 * B or the existing code in the repository). Nothing can be edited or applied from here.
 */
export function DriftCompare({ finding, onClose }: { finding: DriftFinding | null; onClose: () => void }) {
  const [pieces, setPieces] = useState<DriftPieces | null>(null);
  const findingId = finding?.id ?? null;
  useEffect(() => {
    setPieces(null);
    if (!findingId) return;
    let live = true;
    void attempt(() => host.call('drift.pieces', { findingId })).then((p) => {
      if (live && p) setPieces(p);
    });
    return () => {
      live = false;
    };
  }, [findingId]);
  const path = pieces?.b.path || pieces?.a.path || '';
  return (
    <Modal
      open={finding !== null}
      onOpenChange={(o) => !o && onClose()}
      wide
      title={finding ? `Compare · ${DRIFT_WORDS.kinds[finding.kind]}` : 'Compare'}
      description={`Read-only. ${DRIFT_WORDS.honest}${pieces?.cut ? ' Long pieces are cut at 40 KB.' : ''}`}
      footer={
        <Button variant="ghost" onClick={onClose}>
          Close
        </Button>
      }
    >
      {pieces && finding ? (
        <div className="grid grid-cols-2 gap-3 pb-2" aria-label="Pieces">
          <PieceHeading piece={pieces.a} sessionId={finding.a.sessionId} />
          <PieceHeading piece={pieces.b} sessionId={finding.b.sessionId} />
        </div>
      ) : null}
      <div className="h-[60vh] min-h-64 overflow-hidden rounded-[var(--radius)] border border-line" aria-label="Difference">
        {pieces ? (
          <SafeDiffEditor
            height="100%"
            theme="ade-dark"
            original={pieces.a.text}
            modified={pieces.b.text}
            language={languageOf(path)}
            options={{ ...EDITOR_OPTIONS, readOnly: true, originalEditable: false, renderSideBySide: true }}
          />
        ) : (
          <div className="flex h-full items-center justify-center">
            <Waiting className="text-[13px]">Reading both pieces…</Waiting>
          </div>
        )}
      </div>
    </Modal>
  );
}
