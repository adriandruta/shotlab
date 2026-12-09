import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RunRecord } from '../../src/shared/types.ts';
import { pathLabel, settingDifferences } from '../../src/web/features/compare.ts';
import {
  initialDraft,
  loadDraft,
  saveDraft,
  switchExchange,
  validateDraft,
} from '../../src/web/lib/draft.ts';

describe('saved draft', () => {
  const storage = new Map<string, string>();
  beforeEach(() => {
    storage.clear();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => void storage.set(key, value),
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  it('is restored the next time', () => {
    const draft = initialDraft();
    draft.strategy.shot.distance = 3.3;
    saveDraft(draft);
    expect(loadDraft()).toEqual(draft);
  });

  it('is not replaced by incomplete settings', () => {
    const draft = initialDraft();
    saveDraft(draft);
    const broken = structuredClone(draft);
    broken.strategy.shot.distance = NaN;
    saveDraft(broken);
    expect(loadDraft()).toEqual(draft);
  });

  it('falls back to the standard settings when it cannot be read', () => {
    storage.set('shotlab.draft.v1', '{"exchange":"unknown"}');
    expect(loadDraft()).toEqual(initialDraft());
    storage.set('shotlab.draft.v1', 'not json');
    expect(loadDraft()).toEqual(initialDraft());
  });

  it('works without storage', () => {
    vi.stubGlobal('localStorage', {
      getItem: () => {
        throw new Error('denied');
      },
      setItem: () => {
        throw new Error('denied');
      },
    });
    expect(loadDraft()).toEqual(initialDraft());
    expect(() => saveDraft(initialDraft())).not.toThrow();
  });
});

describe('draft checks', () => {
  it('accepts the standard settings', () => {
    expect(validateDraft(initialDraft())).toEqual([]);
  });

  it('names the field and the problem in plain words', () => {
    const draft = initialDraft();
    draft.strategy.shot.distance = NaN;
    draft.execution.leverage = 500;
    draft.execution.balance = 0;
    draft.strategy.markets.whitelist = [];
    const issues = new Map(validateDraft(draft).map(({ path, message }) => [path, message]));
    expect(issues.get('strategy.shot.distance')).toBe('Enter a number');
    expect(issues.get('execution.leverage')).toBe('At most 200');
    expect(issues.get('execution.balance')).toBe('Must be more than 0');
    expect(issues.get('strategy.markets')).toBe('Choose markets or a quote asset');
  });
});

describe('changing the exchange', () => {
  it('takes over its fees and leverage', () => {
    const draft = initialDraft();
    switchExchange(draft, 'bybit-linear');
    expect(draft.execution.takerFee).toBe(0.055);
    switchExchange(draft, 'binance-spot');
    expect(draft.execution).toMatchObject({ makerFee: 0.1, takerFee: 0.1, leverage: 1 });
  });

  it('keeps fees the trader entered', () => {
    const draft = initialDraft();
    draft.execution.makerFee = 0.018;
    switchExchange(draft, 'bybit-linear');
    expect(draft.execution.makerFee).toBe(0.018);
  });

  it('turns to buying on spot, where nothing can be sold short', () => {
    const draft = initialDraft();
    draft.strategy.order.side = 'sell';
    switchExchange(draft, 'binance-spot');
    expect(draft.strategy.order.side).toBe('buy');
  });
});

describe('comparing settings', () => {
  const run = (change: (draft: ReturnType<typeof initialDraft>) => void) => {
    const request = initialDraft();
    change(request);
    return { request } as RunRecord;
  };

  it('lists only what differs', () => {
    const differences = settingDifferences([
      run((draft) => (draft.strategy.general.name = 'A')),
      run((draft) => {
        draft.strategy.general.name = 'B';
        draft.strategy.shot.distance = 0.1 + 0.2;
        draft.strategy.stopLoss.trailing.enabled = true;
        draft.strategy.markets.whitelist = ['A', 'B', 'C', 'D', 'E', 'F'];
      }),
    ]);
    const shown = new Map(differences.map(({ label, values }) => [label, values]));
    expect(shown.get('Shot, distance')).toEqual(['1.5', '0.3']);
    expect(shown.get('Stop loss, trailing, enabled')).toEqual(['Off', 'On']);
    expect(shown.get('Markets, whitelist')?.[1]).toBe('A, B, C, D and 2 more');
    expect([...shown.keys()].some((label) => label.includes('name'))).toBe(false);
  });

  it('ignores details of what is switched off', () => {
    const differences = settingDifferences([
      run(() => undefined),
      run((draft) => {
        draft.strategy.markPrice.enabled = false;
        draft.strategy.markPrice.max = 77;
      }),
    ]);
    expect(differences).toEqual([]);
  });

  it('writes setting names in words', () => {
    expect(pathLabel('strategy.takeProfit.autoPriceDown.timer')).toBe(
      'Take profit, auto price down, timer',
    );
    expect(pathLabel('strategy.qav.filters.0.min')).toBe('QAV, 1, from');
  });
});
