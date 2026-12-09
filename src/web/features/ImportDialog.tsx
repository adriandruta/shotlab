import { FileUp } from 'lucide-react';
import { useMemo, useRef, useState } from 'react';
import { importMoonTrader, type ImportedStrategy } from '../../shared/moontrader.ts';
import { EXCHANGES } from '../../shared/types.ts';
import { Button, Dialog } from '../components/ui.tsx';
import { messageOf } from '../lib/api.ts';
import { plural } from '../lib/format.ts';

interface ImportDialogProps {
  onImport: (imported: ImportedStrategy) => void;
  onClose: () => void;
}

export function ImportDialog({ onImport, onClose }: ImportDialogProps) {
  const [text, setText] = useState('');
  const [chosen, setChosen] = useState(0);
  const [fileError, setFileError] = useState<string | null>(null);
  const file = useRef<HTMLInputElement>(null);

  const { items, error } = useMemo(() => {
    if (!text.trim()) return { items: [], error: null };
    try {
      return { items: importMoonTrader(text), error: null };
    } catch (problem) {
      return { items: [], error: messageOf(problem) };
    }
  }, [text]);
  const selected = items[Math.min(chosen, items.length - 1)];
  const problem = fileError ?? error;

  const readFile = async (picked: File | undefined) => {
    if (!picked) return;
    try {
      setText(await picked.text());
      setFileError(null);
    } catch (issue) {
      setFileError(`The file could not be read: ${messageOf(issue)}`);
    }
    setChosen(0);
  };

  return (
    <Dialog
      title="Import from MoonTrader"
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button
            variant="primary"
            disabled={!selected}
            onClick={() => {
              if (!selected) return;
              onImport(selected);
              onClose();
            }}
          >
            Use these settings
          </Button>
        </>
      }
    >
      <p>
        Paste a Shots or Shots Group algorithm that was copied in MoonTrader or exported with the
        text client, or open the file.
      </p>
      <textarea
        className="input code"
        aria-label="Copied algorithm"
        rows={7}
        spellCheck={false}
        placeholder="Paste here"
        value={text}
        onChange={(event) => {
          setText(event.target.value);
          setChosen(0);
          setFileError(null);
        }}
        onDragOver={(event) => event.preventDefault()}
        onDrop={(event) => {
          const [dropped] = event.dataTransfer.files;
          if (!dropped) return;
          event.preventDefault();
          void readFile(dropped);
        }}
      />
      <input
        ref={file}
        type="file"
        accept=".json,.txt,application/json"
        hidden
        aria-label="Algorithm file"
        onChange={(event) => {
          void readFile(event.target.files?.[0]);
          event.target.value = '';
        }}
      />
      <Button
        size="small"
        icon={<FileUp size={14} aria-hidden />}
        onClick={() => file.current?.click()}
      >
        Open a file
      </Button>
      {problem && (
        <p className="field-error" role="alert">
          {problem}
        </p>
      )}
      {items.length > 1 && (
        <div className="choices" role="radiogroup" aria-label="Algorithms in this export">
          {items.map((item, index) => (
            <label key={index}>
              <input
                type="radio"
                name="algorithm"
                checked={item === selected}
                onChange={() => setChosen(index)}
              />
              {item.strategy.general.name}
              <small>{item.strategy.markets.whitelist.slice(0, 3).join(', ')}</small>
            </label>
          ))}
        </div>
      )}
      {selected && (
        <div className="import-preview">
          <h3>{selected.strategy.general.name}</h3>
          <p>
            {selected.strategy.order.side === 'buy' ? 'Buy' : 'Sell'} at{' '}
            {selected.strategy.shot.distance}%, buffer {selected.strategy.shot.buffer}%
            {selected.exchange && `, ${EXCHANGES[selected.exchange].label}`}
          </p>
          {selected.warnings.length > 0 && (
            <details open={selected.warnings.length <= 4}>
              <summary>{plural(selected.warnings.length, 'note')} about this import</summary>
              <ul>
                {selected.warnings.map((warning) => (
                  <li key={warning}>{warning}</li>
                ))}
              </ul>
            </details>
          )}
        </div>
      )}
    </Dialog>
  );
}
