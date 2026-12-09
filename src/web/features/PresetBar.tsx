import { Download, FolderOpen, Save, Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { Strategy } from '../../shared/strategy.ts';
import type { Preset } from '../../shared/types.ts';
import { useNotify } from '../components/toast.tsx';
import { Button, Confirm, Dialog, Empty, IconButton } from '../components/ui.tsx';
import { api } from '../lib/api.ts';
import { formatDateTime } from '../lib/format.ts';

interface PresetBarProps {
  strategy: Strategy;
  valid: boolean;
  onLoad: (strategy: Strategy) => void;
  onOpenImport: () => void;
}

/** Save, open and import settings. */
export function PresetBar({ strategy, valid, onLoad, onOpenImport }: PresetBarProps) {
  const notify = useNotify();
  const [presets, setPresets] = useState<Preset[]>([]);
  const [browsing, setBrowsing] = useState(false);
  const [replacing, setReplacing] = useState<Preset | null>(null);
  const [deleting, setDeleting] = useState<Preset | null>(null);

  const refresh = () => api.presets().then(setPresets, notify.error);
  useEffect(() => {
    api.presets().then(setPresets, () => undefined);
  }, []);

  const save = async (existing?: Preset) => {
    try {
      await (existing ? api.updatePreset(existing.id, strategy) : api.createPreset(strategy));
      notify.success(`Saved “${strategy.general.name}”`);
      await refresh();
    } catch (error) {
      notify.error(error);
    }
  };
  const remove = async (preset: Preset) => {
    try {
      await api.deletePreset(preset.id);
      await refresh();
    } catch (error) {
      notify.error(error);
    }
  };

  return (
    <div className="preset-bar">
      <Button
        size="small"
        icon={<FolderOpen size={14} aria-hidden />}
        onClick={() => {
          setBrowsing(true);
          void refresh();
        }}
      >
        Presets
      </Button>
      <Button
        size="small"
        icon={<Save size={14} aria-hidden />}
        disabled={!valid}
        title={valid ? undefined : 'Fix the marked settings first'}
        onClick={() => {
          const same = presets.find((preset) => preset.name === strategy.general.name);
          if (same) setReplacing(same);
          else void save();
        }}
      >
        Save
      </Button>
      <Button size="small" icon={<Download size={14} aria-hidden />} onClick={onOpenImport}>
        Import from MoonTrader
      </Button>
      {replacing && (
        <Confirm
          title={`Replace “${replacing.name}”?`}
          action="Replace"
          onConfirm={() => void save(replacing)}
          onClose={() => setReplacing(null)}
        >
          A preset with this name exists. To keep both, change the name at the top of the settings.
        </Confirm>
      )}
      {browsing && (
        <Dialog title="Presets" onClose={() => setBrowsing(false)}>
          {presets.length === 0 ? (
            <Empty title="No presets yet">
              <p>Save the current settings to use them again later.</p>
            </Empty>
          ) : (
            <ul className="preset-list">
              {presets.map((preset) => (
                <li key={preset.id}>
                  <button
                    type="button"
                    onClick={() => {
                      onLoad(preset.strategy);
                      setBrowsing(false);
                    }}
                  >
                    <b>{preset.name}</b>
                    <small>
                      {preset.strategy.order.side === 'buy' ? 'Buy' : 'Sell'} at{' '}
                      {preset.strategy.shot.distance}%, saved {formatDateTime(preset.updatedAt)}
                    </small>
                  </button>
                  <IconButton
                    label={`Delete preset ${preset.name}`}
                    onClick={() => setDeleting(preset)}
                  >
                    <Trash2 size={15} aria-hidden />
                  </IconButton>
                </li>
              ))}
            </ul>
          )}
        </Dialog>
      )}
      {deleting && (
        <Confirm
          title={`Delete “${deleting.name}”?`}
          action="Delete"
          onConfirm={() => void remove(deleting)}
          onClose={() => setDeleting(null)}
        >
          The saved settings are removed for good. Tests that used them stay.
        </Confirm>
      )}
    </div>
  );
}
