// web/src/components/CategoryDonutChart.tsx
import React, { useMemo, useState, useRef, useEffect } from 'react';

export interface CategoryChartItem {
  category: string;
  amount: number;
  color: string;
}

interface CategoryDonutChartProps {
  data: CategoryChartItem[];
  totalAmount: number;
  size?: number;
  strokeWidth?: number;
  highlightedCategory?: string | null;
  onSelectCategory?: (category: string | null) => void;
}

export const CategoryDonutChart: React.FC<CategoryDonutChartProps> = ({
  data,
  totalAmount,
  size = 280,
  strokeWidth = 34,
  highlightedCategory,
  onSelectCategory,
}) => {
  const [selectedCategory, setSelectedCategory] = useState<string | null>(null);
  const [hoveredCategory, setHoveredCategory] = useState<string | null>(null);
  const [mobileExpanded, setMobileExpanded] = useState(false);
  const [isSmallScreen, setIsSmallScreen] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.innerWidth < 640 : false
  );
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    const onResize = () => {
      setIsSmallScreen(window.innerWidth < 640);
    };
    window.addEventListener('resize', onResize);
    return () => {
      window.removeEventListener('resize', onResize);
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, []);

  const maxStrokeWidth = strokeWidth + 6;
  const radius = (size - maxStrokeWidth) / 2;
  const circumference = 2 * Math.PI * radius;
  const center = size / 2;

  const activeSlices = useMemo(() => data.filter((d) => d.amount > 0), [data]);

  const sliceAngles = useMemo(() => {
    if (totalAmount <= 0 || activeSlices.length === 0) return [];

    let accumulatedFraction = 0;
    const hasMultiple = activeSlices.length > 1;

    return activeSlices.map((item) => {
      const fraction = item.amount / totalAmount;
      const startDegNorm = accumulatedFraction * 360;
      const endDegNorm = (accumulatedFraction + fraction) * 360;
      const sliceDeg = endDegNorm - startDegNorm;

      const gapDeg = hasMultiple ? Math.min(2, sliceDeg * 0.35) : 0;
      const drawFraction = hasMultiple ? Math.max(0.003, (sliceDeg - gapDeg) / 360) : 1;

      const strokeDasharray = hasMultiple
        ? `${circumference * drawFraction} ${circumference * (1 - drawFraction)}`
        : `${circumference} 0`;
      const strokeDashoffset = hasMultiple
        ? -circumference * (accumulatedFraction + gapDeg / 2 / 360)
        : 0;

      accumulatedFraction += fraction;
      return {
        ...item,
        percentage: fraction * 100,
        strokeDasharray,
        strokeDashoffset,
        startDegNorm,
        endDegNorm,
      };
    });
  }, [activeSlices, totalAmount, circumference]);

  const legendSlices = useMemo(
    () => [...sliceAngles].sort((a, b) => b.amount - a.amount),
    [sliceAngles]
  );

  const activeCat = hoveredCategory ?? highlightedCategory ?? selectedCategory;
  const activeSlice = useMemo(() => {
    if (!activeCat) return null;
    return sliceAngles.find((s) => s.category === activeCat) || null;
  }, [activeCat, sliceAngles]);

  const handleSelectSlice = (cat: string) => {
    if (selectedCategory === cat) {
      setSelectedCategory(null);
      onSelectCategory?.(null);
      if (timerRef.current) clearTimeout(timerRef.current);
      return;
    }
    setSelectedCategory(cat);
    onSelectCategory?.(cat);
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => {
      setSelectedCategory(null);
      onSelectCategory?.(null);
    }, 4500);
  };

  // On large screens, display all categories without collapsing into "+N more".
  // On small mobile widths (<640px), show top 6 with an expandable "+N more" chip.
  const smallLimit = 6;
  const visibleLegendSlices =
    isSmallScreen && !mobileExpanded ? legendSlices.slice(0, smallLimit) : legendSlices;
  const hiddenMobileCount =
    isSmallScreen && !mobileExpanded ? Math.max(0, legendSlices.length - smallLimit) : 0;

  if (totalAmount <= 0 || activeSlices.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center py-4 w-full">
        <div className="relative flex items-center justify-center w-[210px] h-[210px] sm:w-[245px] sm:h-[245px] lg:w-[280px] lg:h-[280px]">
          <svg viewBox={`0 0 ${size} ${size}`} className="w-full h-full">
            <circle
              cx={center}
              cy={center}
              r={radius}
              stroke="var(--surface-elevated)"
              strokeWidth={strokeWidth}
              fill="transparent"
            />
          </svg>
          <div className="absolute inset-0 flex flex-col items-center justify-center pointer-events-none">
            <span className="text-[10px] font-extrabold tracking-wider uppercase text-[var(--text-muted)]">
              TOTAL SPENT
            </span>
            <span className="text-2xl font-extrabold tabular-nums text-[var(--text-secondary)]">
              ₹0
            </span>
          </div>
        </div>
        <p className="text-xs font-medium text-[var(--text-muted)] mt-2">
          No category expenses recorded this month
        </p>
      </div>
    );
  }

  return (
    <div className="flex flex-col items-center justify-center py-2 w-full">
      {/* Responsive Circle: compact on small screens, prominently larger on desktop */}
      <div className="relative flex items-center justify-center w-[215px] h-[215px] sm:w-[250px] sm:h-[250px] lg:w-[288px] lg:h-[288px]">
        <svg viewBox={`0 0 ${size} ${size}`} className="w-full h-full overflow-visible">
          <g transform={`rotate(-90 ${center} ${center})`}>
            <circle
              cx={center}
              cy={center}
              r={radius}
              stroke="var(--surface-elevated)"
              strokeWidth={strokeWidth}
              fill="transparent"
            />
            {sliceAngles.map((slice) => {
              const isSelected = activeCat === slice.category;
              return (
                <circle
                  key={slice.category}
                  cx={center}
                  cy={center}
                  r={radius}
                  stroke={slice.color}
                  strokeWidth={isSelected ? strokeWidth + 6 : strokeWidth}
                  strokeDasharray={slice.strokeDasharray}
                  strokeDashoffset={slice.strokeDashoffset}
                  strokeLinecap="butt"
                  fill="transparent"
                  opacity={activeCat && !isSelected ? 0.35 : 1}
                  className="cursor-pointer transition-all duration-200"
                  onMouseEnter={() => setHoveredCategory(slice.category)}
                  onMouseLeave={() => setHoveredCategory(null)}
                  onClick={() => handleSelectSlice(slice.category)}
                />
              );
            })}
          </g>
        </svg>

        <div className="absolute inset-0 flex flex-col items-center justify-center px-8 text-center pointer-events-none">
          {activeSlice ? (
            <>
              <span
                className="text-[11px] font-extrabold tracking-wider uppercase truncate max-w-[140px]"
                style={{ color: activeSlice.color }}
              >
                {activeSlice.category}
              </span>
              <span className="text-xl sm:text-2xl font-extrabold tabular-nums text-[var(--text-primary)] mt-0.5">
                ₹{activeSlice.amount.toLocaleString('en-IN', { maximumFractionDigits: 0 })}
              </span>
              <span className="text-[11px] font-bold mt-0.5" style={{ color: activeSlice.color }}>
                {activeSlice.percentage.toFixed(1)}% of total
              </span>
            </>
          ) : (
            <>
              <span className="text-[10px] sm:text-[11px] font-extrabold tracking-wider uppercase text-[var(--text-muted)]">
                TOTAL SPENT
              </span>
              <span className="text-xl sm:text-2xl font-extrabold tabular-nums text-[var(--text-primary)] mt-0.5">
                ₹{totalAmount.toLocaleString('en-IN', { maximumFractionDigits: 0 })}
              </span>
              <span className="text-[11px] font-semibold text-[var(--text-secondary)] mt-0.5">
                {activeSlices.length} {activeSlices.length === 1 ? 'category' : 'categories'}
              </span>
            </>
          )}
        </div>
      </div>

      {/* Interactive Legend Chips: Full list on web/desktop, smartly compact on small screens */}
      <div className="flex flex-wrap justify-center gap-1.5 mt-4 w-full max-w-md">
        {visibleLegendSlices.map((slice) => {
          const isSelected = activeCat === slice.category;
          return (
            <button
              key={slice.category}
              type="button"
              onClick={() => handleSelectSlice(slice.category)}
              onMouseEnter={() => setHoveredCategory(slice.category)}
              onMouseLeave={() => setHoveredCategory(null)}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-medium transition cursor-pointer border"
              style={{
                backgroundColor: isSelected ? `${slice.color}1F` : 'var(--surface-elevated)',
                borderColor: isSelected ? slice.color : 'var(--border-subtle)',
                color: isSelected ? slice.color : 'var(--text-secondary)',
                fontWeight: isSelected ? 700 : 500,
              }}
            >
              <span
                className="w-2 h-2 rounded-full shrink-0"
                style={{ backgroundColor: slice.color }}
              />
              <span>
                {slice.category} • {slice.percentage.toFixed(0)}%
              </span>
            </button>
          );
        })}
        {hiddenMobileCount > 0 ? (
          <button
            type="button"
            onClick={() => setMobileExpanded(true)}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-semibold text-[var(--accent)] bg-[var(--surface-elevated)] border border-[var(--border)] cursor-pointer"
          >
            +{hiddenMobileCount} more
          </button>
        ) : isSmallScreen && mobileExpanded && legendSlices.length > smallLimit ? (
          <button
            type="button"
            onClick={() => setMobileExpanded(false)}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-semibold text-[var(--text-muted)] bg-[var(--surface-elevated)] border border-[var(--border)] cursor-pointer"
          >
            Show less
          </button>
        ) : null}
      </div>
    </div>
  );
};
