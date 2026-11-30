import { useState } from 'react';
import type { ExecutionBoardProjection } from '@zana-ai/zcc-domain/product';
import { useData } from '@/store';
import { Modal } from './Modal.js';

interface CloseSquadRunDialogProps {
  execution: Pick<ExecutionBoardProjection, 'projectId' | 'executionId' | 'jobTitle'>;
  onCancel: () => void;
  onClosed: () => void;
}

export function CloseSquadRunDialog({ execution, onCancel, onClosed }: CloseSquadRunDialogProps) {
  const [closing, setClosing] = useState(false);
  const [error, setError] = useState<string>();
  const cancel = () => {
    if (!closing) onCancel();
  };
  const close = async () => {
    if (closing) return;
    setClosing(true);
    setError(undefined);
    try {
      const result = await window.cc.executionBoard.dismiss(execution.projectId, execution.executionId);
      if (!result.ok) {
        setError(result.message ?? result.code);
        return;
      }
      useData.getState().dismissTerminals(result.value.dismissedSessionIds);
      onClosed();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setClosing(false);
    }
  };

  return (
    <Modal
      title="Close run and agents?"
      onClose={cancel}
      hideClose
      footer={
        <>
          <button type="button" className="btn" autoFocus disabled={closing} onClick={cancel}>Cancel</button>
          <button type="button" className="btn danger" disabled={closing} onClick={() => void close()}>
            {closing ? 'Closing…' : 'Close run and agents'}
          </button>
        </>
      }
    >
      <div>
        This closes the agent sessions for <strong>{execution.jobTitle}</strong> and removes the run from Agents and Squads.
      </div>
      {error && <p role="alert">Couldn’t close the run. {error}</p>}
    </Modal>
  );
}
