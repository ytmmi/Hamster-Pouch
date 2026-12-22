import type { JSX } from "react";

export function PlayerSvgFilterDefs({
  filterId,
  needsSvgFilter,
  gammaEnabled,
  gammaExponent,
  sharpenEnabled,
  sharpenKernel,
}: {
  filterId: string;
  needsSvgFilter: boolean;
  gammaEnabled: boolean;
  gammaExponent: number;
  sharpenEnabled: boolean;
  sharpenKernel: string;
}): JSX.Element | null {
  if (!needsSvgFilter) return null;
  return (
    <svg className="player-svg-defs" width="0" height="0" aria-hidden="true">
      <defs>
        <filter id={filterId} colorInterpolationFilters="sRGB">
          {gammaEnabled && (
            <feComponentTransfer>
              <feFuncR type="gamma" amplitude="1" exponent={gammaExponent} offset="0" />
              <feFuncG type="gamma" amplitude="1" exponent={gammaExponent} offset="0" />
              <feFuncB type="gamma" amplitude="1" exponent={gammaExponent} offset="0" />
            </feComponentTransfer>
          )}
          {sharpenEnabled && (
            <feConvolveMatrix order="3" preserveAlpha="true" kernelMatrix={sharpenKernel} />
          )}
        </filter>
      </defs>
    </svg>
  );
}
