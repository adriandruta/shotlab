import { Trash2 } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import type { CacheInfo } from '../../shared/types.ts';
import { useNotify } from '../components/toast.tsx';
import { Button, Confirm } from '../components/ui.tsx';
import { api } from '../lib/api.ts';
import { bytes, plural } from '../lib/format.ts';

export function DataPage({ busy }: { busy: boolean }) {
  const notify = useNotify();
  const [info, setInfo] = useState<CacheInfo | null>(null);
  const [confirming, setConfirming] = useState(false);
  const refresh = useCallback(() => {
    api.cache().then(setInfo, notify.error);
  }, [notify]);
  useEffect(refresh, [refresh]);

  const clear = async () => {
    try {
      await api.clearCache();
      notify.success('Downloaded market data cleared');
    } catch (error) {
      notify.error(error);
    }
    refresh();
  };

  const total = info ? info.trades.bytes + info.candles.bytes : 0;
  return (
    <section className="page page-narrow">
      <header className="page-head">
        <div>
          <h1>Downloaded data</h1>
          <p>
            Trades and candles are kept on this computer, so repeating a test on the same period
            needs no download.
          </p>
        </div>
      </header>
      <div className="panel">
        <dl className="facts">
          <div>
            <dt>Trades</dt>
            <dd className="num">
              {info ? bytes(info.trades.bytes) : '…'}{' '}
              <small>{info && plural(info.trades.files, 'file')}</small>
            </dd>
          </div>
          <div>
            <dt>Candles</dt>
            <dd className="num">
              {info ? bytes(info.candles.bytes) : '…'}{' '}
              <small>{info && plural(info.candles.files, 'file')}</small>
            </dd>
          </div>
          <div className="full">
            <dt>Folder</dt>
            <dd>
              <code>{info?.path ?? '…'}</code>
            </dd>
          </div>
        </dl>
        <Button
          variant="danger"
          icon={<Trash2 size={15} aria-hidden />}
          disabled={busy || total === 0}
          onClick={() => setConfirming(true)}
        >
          Clear downloaded data
        </Button>
        {busy && <p className="note">Available again when the running test is done.</p>}
      </div>
      {confirming && (
        <Confirm
          title="Clear downloaded data?"
          action="Clear"
          onConfirm={() => void clear()}
          onClose={() => setConfirming(false)}
        >
          This frees {bytes(total)}. Your tests and presets stay. Market data is downloaded again
          when a test needs it.
        </Confirm>
      )}
    </section>
  );
}
