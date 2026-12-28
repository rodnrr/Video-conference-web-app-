import type { FilterMode } from '../../shared/protocol';

const FILTERS: Array<{ id: FilterMode; label: string; compact: string }> = [
  { id: 'clear', label: 'Clear', compact: 'Clear' },
  { id: 'face', label: 'Face blur', compact: 'Face' },
  { id: 'full', label: 'Full blur', compact: 'Blur' },
  { id: 'pixelate', label: 'Pixelate', compact: 'Pixel' },
];

type Props = {
  value: FilterMode;
  onChange: (mode: FilterMode) => void;
  compact?: boolean;
};

export function FilterBar({ value, onChange, compact }: Props) {
  return (
    <div className={`grid ${compact ? 'grid-cols-4 gap-1' : 'grid-cols-2 sm:grid-cols-4 gap-2'}`}>
      {FILTERS.map((filter) => {
        const active = value === filter.id;
        return (
          <button
            key={filter.id}
            type="button"
            data-testid={`filter-${filter.id}`}
            onClick={() => onChange(filter.id)}
            className={`rounded-xl px-3 py-2 text-sm transition ${
              active
                ? 'bg-teal-300 text-slate-950 font-semibold'
                : 'bg-white/5 text-slate-200 hover:bg-white/10'
            }`}
          >
            {compact ? filter.compact : filter.label}
          </button>
        );
      })}
    </div>
  );
}
